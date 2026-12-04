// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath
import { randomUUID } from "node:crypto";
import { afterEach, expect, test, vi } from "vitest";
import { sourceParamsFingerprint } from "@omnesis/core";
import { SCOPE_WRITE_ALL, type DocumentInput } from "@omnesis/types";
import { createDatabase, upsertDocuments } from "../../db.js";
import { upsertWithCursorYieldable } from "../../data/repositories/DocumentRepository.js";
import { directWriteGate } from "../../write-gate.js";
import { DocumentService } from "./DocumentService.js";
import { EventService } from "./EventService.js";
import { computeSnapshotAbsencePlan } from "../../data/repositories/AbsenceRepository.js";
import { planRestorerSnapshot } from "../../absence/restorer-snapshot.js";
import { beginSyncAttempt, getSyncState } from "../../data/repositories/SyncStateRepository.js";
import {
  preparePendingSourcePage,
  abandonPendingSourcePage,
} from "../../data/repositories/PendingSourcePageRepository.js";
import {
  recordDeletionClaims,
  recordPresenceClaims,
} from "../../data/repositories/ReplicaDeletionClaimRepository.js";
const dbs: ReturnType<typeof createDatabase>[] = [];
afterEach(() => {
  for (const db of dbs.splice(0)) db.close();
});
function fixture(maxAge?: string) {
  const db = createDatabase(":memory:");
  dbs.push(db);
  db.exec(
    "INSERT INTO devices(id,name,kind,paired_at) VALUES('owner','Owner','collector',1),('member','Member','collector',1); INSERT INTO sources(id,type,account_id,device_id,multi_device_mode,created_at,updated_at,config) VALUES('fixture:binding','fixture','binding','owner','exclusive',1,1,'{\"params\":{\"folder\":\"shared\"}}'); INSERT INTO source_devices(source_id,device_id,config_override,added_at) VALUES('fixture:binding','member','{\"params\":{\"folder\":\"member\"}}',1)",
  );
  const sourceId = "fixture:binding",
    providerId = "fixture",
    deviceId = "member";
  const gate = directWriteGate(db);
  let race: undefined | (() => void);
  const io = vi.fn(
    async (
      ...args: Parameters<typeof computeSnapshotAbsencePlan> extends [unknown, ...infer P]
        ? P
        : never
    ) => {
      const plan = computeSnapshotAbsencePlan(db, ...args);
      race?.();
      return plan;
    },
  );
  let config: Record<string, unknown> =
    maxAge === undefined ? {} : { sources: { default: { maxAge } } };
  const revision = new Int32Array(new SharedArrayBuffer(4));
  const setConfig = (next: Record<string, unknown>) => {
    config = next;
    Atomics.add(revision, 0, 1);
  };
  const service = new DocumentService({
    configStore: {
      get: () => config,
      captureRevisionFence: () => ({
        buffer: revision.buffer,
        revision: Atomics.load(revision, 0),
      }),
    },
    db,
    writeGate: gate,
    events: new EventService(db, undefined, false),
    ioGate: {
      snapshotAbsencePlan: io,
      restorerSnapshot: async (
        ...args: Parameters<typeof planRestorerSnapshot> extends [unknown, ...infer P] ? P : never
      ) => {
        const plan = planRestorerSnapshot(db, ...args);
        race?.();
        return plan;
      },
    },
  } as any);
  const doc = (id: string, partitionKey = "one") =>
    ({
      providerId,
      sourceId,
      externalId: id,
      title: "Fictional item",
      content: "fictional",
      contentHash: id,
      metadata: { documentType: "file" },
      partitionKey,
      sourceCreatedAt: new Date().toISOString(),
      sourceUpdatedAt: new Date().toISOString(),
    }) as unknown as DocumentInput;
  upsertDocuments(db, [doc("held"), doc("other", "two")]);
  const epoch = beginSyncAttempt(db, sourceId);
  const hash = sourceParamsFingerprint({ folder: "member" });
  const page = (extra: Record<string, unknown> = {}) =>
    service.upsertWithCursor({
      callerScopes: [SCOPE_WRITE_ALL],
      snapshotDeviceId: deviceId,
      body: {
        providerId,
        sourceId,
        documents: [],
        presentExternalIds: [],
        hasMore: false,
        cursor: { checkpoint: "advanced" },
        wipeEpoch: epoch,
        snapshotParamsFingerprint: hash,
        ...extra,
      },
    } as any);
  return {
    db,
    service,
    gate,
    sourceId,
    providerId,
    deviceId,
    doc,
    epoch,
    hash,
    page,
    io,
    setConfig,
    setMaxAge: (age: string) => setConfig({ sources: { default: { maxAge: age } } }),
    setRace: (fn: () => void) => {
      race = fn;
    },
  };
}
test.each(["flat", "partition"])(
  "stale %s source instances withhold snapshot marks while content and cursor progress",
  async (kind) => {
    const f = fixture();
    f.db
      .prepare("UPDATE source_devices SET config_override=? WHERE source_id=? AND device_id=?")
      .run('{"params":{"folder":"changed"}}', f.sourceId, f.deviceId);
    const shape =
      kind === "flat"
        ? {}
        : {
            presentExternalIds: undefined,
            presentClaims: [{ partition: "one", ids: [] }],
          };
    const result = await f.page({ ...shape, documents: [f.doc("new-content")] });
    expect(result).toMatchObject({ ingested: 1, reconcileDeferred: true });
    expect(getSyncState(f.db, f.sourceId)?.cursor).toContain("advanced");
    expect(f.db.prepare("SELECT count(*) FROM document_absences").pluck().get()).toBe(0);
    expect(f.io).not.toHaveBeenCalled();
  },
);
test("the authenticated member overlay is used even with a shared cursor row", async () => {
  const f = fixture();
  await f.page();
  expect(f.db.prepare("SELECT count(*) FROM document_absences").pluck().get()).toBe(2);
});
test.each(["mark", "clear"])(
  "configuration changes after reader planning cannot apply snapshot %s effects",
  async (effect) => {
    const f = fixture();
    if (effect === "clear") await f.page();
    const before = f.db.prepare("SELECT * FROM document_absences ORDER BY document_id").all();
    f.setRace(() =>
      f.db
        .prepare("UPDATE sources SET config=? WHERE id=?")
        .run('{"params":{"folder":"shared","extra":true}}', f.sourceId),
    );
    const result = await f.page({
      presentExternalIds: effect === "clear" ? ["held", "other"] : [],
    });
    expect(result.reconcileDeferred).toBe(true);
    expect(f.db.prepare("SELECT * FROM document_absences ORDER BY document_id").all()).toEqual(
      before,
    );
    expect(getSyncState(f.db, f.sourceId)?.cursor).toContain("advanced");
  },
);
test("legacy persisted pages without a factory hash retain their snapshot meaning", async () => {
  const f = fixture();
  const id = randomUUID();
  preparePendingSourcePage(f.db, {
    id,
    sourceId: f.sourceId,
    cursorRow: "",
    deviceId: f.deviceId,
    writeEpoch: f.epoch,
    payload: {
      result: { cursor: { checkpoint: "legacy" }, hasMore: false, presentExternalIds: [] },
    },
  });
  const result = await f.page({
    pendingPageId: id,
    snapshotParamsFingerprint: undefined,
    cursor: { checkpoint: "legacy" },
  });
  expect(result.reconcileDeferred).toBeUndefined();
  expect(f.db.prepare("SELECT count(*) FROM document_absences").pluck().get()).toBe(2);
});
test("a prepared page cannot relabel its immutable snapshot hash", async () => {
  const f = fixture();
  const id = randomUUID();
  preparePendingSourcePage(f.db, {
    id,
    sourceId: f.sourceId,
    cursorRow: "",
    deviceId: f.deviceId,
    writeEpoch: f.epoch,
    payload: {
      result: {
        cursor: {},
        hasMore: false,
        presentExternalIds: [],
        snapshotParamsFingerprint: sourceParamsFingerprint({ folder: "old" }),
      },
    },
  });
  const result = await f.page({ pendingPageId: id });
  expect(result.reconcileDeferred).toBe(true);
  expect(f.db.prepare("SELECT count(*) FROM document_absences").pluck().get()).toBe(0);
  expect(getSyncState(f.db, f.sourceId)?.cursor).toContain("advanced");
});
test("a replicated restorer snapshot cannot clear or corroborate disputes using stale factory parameters", async () => {
  const f = fixture();
  recordDeletionClaims(f.db, f.providerId, f.sourceId, "owner", ["held", "other"], 1);
  recordPresenceClaims(f.db, f.providerId, f.sourceId, f.deviceId, ["held", "other"], 2);
  const args = {
    callerScopes: [SCOPE_WRITE_ALL],
    snapshotDeviceId: f.deviceId,
    replicaClaimDeviceId: f.deviceId,
    reconcileAuthority: false,
    body: {
      providerId: f.providerId,
      sourceId: f.sourceId,
      documents: [],
      presentExternalIds: [],
      snapshotParamsFingerprint: f.hash,
      hasMore: false,
      cursor: {},
      wipeEpoch: f.epoch,
    },
  };
  await f.service.upsertWithCursor(args);
  const before = f.db
    .prepare(
      "SELECT external_id,omissions FROM replica_deletion_claims WHERE device_id=? ORDER BY external_id",
    )
    .all(f.deviceId);
  f.db
    .prepare("UPDATE source_devices SET config_override=? WHERE source_id=? AND device_id=?")
    .run('{"params":{"folder":"changed"}}', f.sourceId, f.deviceId);
  await f.service.upsertWithCursor({
    ...args,
    body: { ...args.body, presentExternalIds: ["held"] },
  });
  expect(
    f.db
      .prepare(
        "SELECT external_id,omissions FROM replica_deletion_claims WHERE device_id=? ORDER BY external_id",
      )
      .all(f.deviceId),
  ).toEqual(before);
});

test.each(["named", "omitted"])(
  "a config change after restorer projection withholds %s evidence",
  async (kind) => {
    const f = fixture();
    recordDeletionClaims(f.db, f.providerId, f.sourceId, "owner", ["held"], 1);
    recordPresenceClaims(f.db, f.providerId, f.sourceId, f.deviceId, ["held"], 2);
    const args = {
      callerScopes: [SCOPE_WRITE_ALL],
      snapshotDeviceId: f.deviceId,
      replicaClaimDeviceId: f.deviceId,
      reconcileAuthority: false,
      body: {
        providerId: f.providerId,
        sourceId: f.sourceId,
        documents: [],
        presentExternalIds: [],
        snapshotParamsFingerprint: f.hash,
        hasMore: false,
        cursor: {},
        wipeEpoch: f.epoch,
      },
    };
    await f.service.upsertWithCursor(args);
    const before = f.db
      .prepare("SELECT * FROM replica_deletion_claims ORDER BY external_id,device_id")
      .all();
    f.setRace(() =>
      f.db
        .prepare("UPDATE source_devices SET config_override=? WHERE source_id=? AND device_id=?")
        .run('{"params":{"folder":"changed"}}', f.sourceId, f.deviceId),
    );
    const result = await f.service.upsertWithCursor({
      ...args,
      body: { ...args.body, presentExternalIds: kind === "named" ? ["held"] : [] },
    });
    expect(result.reconcileDeferred).toBe(true);
    expect(
      f.db.prepare("SELECT * FROM replica_deletion_claims ORDER BY external_id,device_id").all(),
    ).toEqual(before);
  },
);
test("standalone snapshot reconciliation uses the captured authenticated member binding", async () => {
  const f = fixture();
  const reconcile = () =>
    f.service.reconcile(
      f.providerId,
      f.sourceId,
      [],
      f.epoch,
      true,
      "",
      "",
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      f.hash,
      f.deviceId,
    );
  f.setRace(() =>
    f.db
      .prepare("UPDATE sources SET config=? WHERE id=?")
      .run('{"params":{"folder":"shared","changed":true}}', f.sourceId),
  );
  expect(await reconcile()).toMatchObject({ deleted: 0, reconcileDeferred: true });
  expect(f.db.prepare("SELECT count(*) FROM document_absences").pluck().get()).toBe(0);
  f.io.mockClear();
  expect(await reconcile()).toMatchObject({ deleted: 0, reconcileDeferred: true });
  expect(f.io).not.toHaveBeenCalled();
});

test.each(["stale", "current", "legacy", "positive-only"])(
  "explicit document tombstones use captured factory binding (%s)",
  async (mode) => {
    const f = fixture();
    if (mode !== "current")
      f.db
        .prepare("UPDATE source_devices SET config_override=? WHERE source_id=? AND device_id=?")
        .run('{"params":{"folder":"changed"}}', f.sourceId, f.deviceId);
    const result = await f.page({
      presentExternalIds: undefined,
      deletedExternalIds: mode === "positive-only" ? undefined : ["held"],
      documents: [f.doc("new-content")],
      snapshotParamsFingerprint: mode === "legacy" ? undefined : f.hash,
    });
    if (mode === "stale") {
      expect(result).toMatchObject({
        rejected: true,
        reason: "parameters",
        ingested: 0,
        tombstonedDeleted: 0,
      });
      expect(
        f.db.prepare("SELECT external_id FROM documents ORDER BY external_id").pluck().all(),
      ).toEqual(["held", "other"]);
      expect(getSyncState(f.db, f.sourceId)).toBeNull();
    } else {
      expect(result).toMatchObject({
        ingested: 1,
        tombstonedDeleted: mode === "positive-only" ? 0 : 1,
      });
      expect(
        f.db.prepare("SELECT external_id FROM documents ORDER BY external_id").pluck().all(),
      ).toEqual(
        mode === "positive-only" ? ["held", "new-content", "other"] : ["new-content", "other"],
      );
      expect(getSyncState(f.db, f.sourceId)?.cursor).toContain("advanced");
    }
  },
);

test("a parameter change during document reader planning rejects the whole negative page", async () => {
  const f = fixture();
  f.setRace(() =>
    f.db
      .prepare("UPDATE source_devices SET config_override=? WHERE source_id=? AND device_id=?")
      .run('{"params":{"folder":"changed"}}', f.sourceId, f.deviceId),
  );
  expect(
    await f.page({ deletedExternalIds: ["held"], documents: [f.doc("new-content")] }),
  ).toMatchObject({ rejected: true, reason: "parameters", ingested: 0 });
  expect(
    f.db.prepare("SELECT external_id FROM documents ORDER BY external_id").pluck().all(),
  ).toEqual(["held", "other"]);
  expect(getSyncState(f.db, f.sourceId)).toBeNull();
});
test("committed document journal replay survives changed factory parameters without deleting a restored body", async () => {
  const f = fixture();
  const id = randomUUID();
  const body = {
    presentExternalIds: undefined,
    deletedExternalIds: ["held"],
    documents: [f.doc("new-content")],
    snapshotParamsFingerprint: f.hash,
    hasMore: false,
    cursor: { checkpoint: "advanced" },
  };
  preparePendingSourcePage(f.db, {
    id,
    sourceId: f.sourceId,
    cursorRow: "",
    deviceId: f.deviceId,
    writeEpoch: f.epoch,
    payload: { result: body },
  });
  await f.page({ ...body, pendingPageId: id });
  f.db
    .prepare("UPDATE source_devices SET config_override=? WHERE source_id=? AND device_id=?")
    .run('{"params":{"folder":"changed"}}', f.sourceId, f.deviceId);
  upsertDocuments(f.db, [f.doc("held")]);
  const replay = await f.page({ ...body, pendingPageId: id });
  expect(replay.rejected).toBeUndefined();
  expect(
    f.db.prepare("SELECT external_id FROM documents WHERE external_id='held'").pluck().get(),
  ).toBe("held");
  expect(
    f.db
      .prepare("SELECT cursor_committed FROM pending_source_pages WHERE page_id=?")
      .pluck()
      .get(id),
  ).toBe(1);
});
test("a refused uncommitted negative keeps its source cursor so a reloaded source can deliver the real deletion", async () => {
  const f = fixture();
  const oldId = randomUUID();
  const result = {
    cursor: { checkpoint: "advanced" },
    hasMore: false,
    deletedExternalIds: ["held"],
    snapshotParamsFingerprint: f.hash,
  };
  preparePendingSourcePage(f.db, {
    id: oldId,
    sourceId: f.sourceId,
    cursorRow: "",
    deviceId: f.deviceId,
    writeEpoch: f.epoch,
    payload: { result },
  });
  f.db
    .prepare("UPDATE source_devices SET config_override=? WHERE source_id=? AND device_id=?")
    .run('{"params":{"folder":"changed"}}', f.sourceId, f.deviceId);
  expect(
    await f.page({ ...result, presentExternalIds: undefined, pendingPageId: oldId }),
  ).toMatchObject({ rejected: true, reason: "parameters" });
  expect(getSyncState(f.db, f.sourceId)).toBeNull();
  expect(
    f.db
      .prepare("SELECT cursor_committed FROM pending_source_pages WHERE page_id=?")
      .pluck()
      .get(oldId),
  ).toBe(0);
  expect(
    abandonPendingSourcePage(f.db, {
      id: oldId,
      sourceId: f.sourceId,
      cursorRow: "",
      deviceId: f.deviceId,
      writeEpoch: f.epoch,
    }),
  ).toBe(true);
  const nextId = randomUUID();
  const fresh = {
    ...result,
    snapshotParamsFingerprint: sourceParamsFingerprint({ folder: "changed" }),
  };
  preparePendingSourcePage(f.db, {
    id: nextId,
    sourceId: f.sourceId,
    cursorRow: "",
    deviceId: f.deviceId,
    writeEpoch: f.epoch,
    payload: { result: fresh },
  });
  expect(
    await f.page({ ...fresh, presentExternalIds: undefined, pendingPageId: nextId }),
  ).toMatchObject({ tombstonedDeleted: 1 });
  expect(getSyncState(f.db, f.sourceId)?.cursor).toContain("advanced");
});

test("yieldable writer refuses stale explicit negatives before any pre-final positive chunk", () => {
  const f = fixture();
  f.db
    .prepare("UPDATE source_devices SET config_override=? WHERE source_id=? AND device_id=?")
    .run('{"params":{"folder":"changed"}}', f.sourceId, f.deviceId);
  const outcome = upsertWithCursorYieldable(
    f.db,
    {
      providerId: f.providerId,
      sourceId: f.sourceId,
      documents: [f.doc("first"), f.doc("second"), f.doc("last")],
      deletedExternalIds: ["held"],
      cursor: { checkpoint: "advanced" },
      hasMore: false,
      wipeEpoch: f.epoch,
      snapshotParamsBinding: { fingerprint: f.hash, deviceId: f.deviceId },
    },
    { chunkSize: 1, token: { requested: () => true } },
  );
  expect(outcome).toMatchObject({
    kind: "done",
    value: { rejected: true, parametersRejected: true },
  });
  expect(
    f.db.prepare("SELECT external_id FROM documents ORDER BY external_id").pluck().all(),
  ).toEqual(["held", "other"]);
  expect(getSyncState(f.db, f.sourceId)).toBeNull();
});

test("maxAge reload cannot authorize explicit negatives from an unlimited old constructor", async () => {
  const f = fixture("1d");
  f.db
    .prepare(
      "UPDATE documents SET source_created_at='2020-01-01T00:00:00Z' WHERE external_id='held'",
    )
    .run();
  const result = await f.page({
    presentExternalIds: undefined,
    deletedExternalIds: ["held"],
    documents: [f.doc("new-content")],
  });
  expect(result).toMatchObject({
    rejected: true,
    reason: "parameters",
    ingested: 0,
    tombstonedDeleted: 0,
  });
  expect(
    f.db.prepare("SELECT external_id FROM documents ORDER BY external_id").pluck().all(),
  ).toEqual(["held", "other"]);
  expect(getSyncState(f.db, f.sourceId)).toBeNull();
});

test("a current limited constructor and equivalent unlimited views retain negative authority", async () => {
  const f = fixture("1d");
  expect(
    await f.page({
      presentExternalIds: undefined,
      deletedExternalIds: ["held"],
      snapshotParamsFingerprint: sourceParamsFingerprint({ folder: "member" }, "1d"),
    }),
  ).toMatchObject({ tombstonedDeleted: 1 });
  f.setMaxAge("unlimited");
  expect(
    await f.page({
      presentExternalIds: undefined,
      deletedExternalIds: ["other"],
      snapshotParamsFingerprint: sourceParamsFingerprint({ folder: "member" }),
    }),
  ).toMatchObject({ tombstonedDeleted: 1 });
});
test("a global maxAge change during document reader planning fences the negative transaction", async () => {
  const f = fixture("1d");
  f.setRace(() => f.setMaxAge("2d"));
  expect(
    await f.page({
      deletedExternalIds: ["held"],
      documents: [f.doc("new-content")],
      snapshotParamsFingerprint: sourceParamsFingerprint({ folder: "member" }, "1d"),
    }),
  ).toMatchObject({ rejected: true, reason: "parameters", ingested: 0 });
  expect(
    f.db.prepare("SELECT external_id FROM documents ORDER BY external_id").pluck().all(),
  ).toEqual(["held", "other"]);
  expect(getSyncState(f.db, f.sourceId)).toBeNull();
});
const ageViews: Array<{
  name: string;
  config: Record<string, unknown>;
  sourceAge?: string;
  memberAge?: string;
  expected?: string;
}> = [
  { name: "global", config: { dataRetention: { maxAge: "3d" } }, expected: "3d" },
  {
    name: "default",
    config: { dataRetention: { maxAge: "3d" }, sources: { default: { maxAge: "2d" } } },
    expected: "2d",
  },
  {
    name: "instance",
    config: {
      sources: {
        default: { maxAge: "3d" },
        fixture: { maxAge: "2d" },
        "fixture:binding": { maxAge: "1d" },
      },
    },
    expected: "1d",
  },
  {
    name: "source",
    config: { sources: { default: { maxAge: "1d" } } },
    sourceAge: "4d",
    expected: "4d",
  },
  {
    name: "member",
    config: { sources: { default: { maxAge: "1d" } } },
    sourceAge: "4d",
    memberAge: "unlimited",
    expected: undefined,
  },
];
test.each(ageViews)("factory age binding follows $name policy precedence", async (view) => {
  const f = fixture();
  f.setConfig(view.config);
  if (view.sourceAge)
    f.db
      .prepare("UPDATE sources SET config=? WHERE id=?")
      .run(JSON.stringify({ params: { folder: "shared" }, maxAge: view.sourceAge }), f.sourceId);
  if (view.memberAge)
    f.db
      .prepare("UPDATE source_devices SET config_override=? WHERE source_id=? AND device_id=?")
      .run(
        JSON.stringify({ params: { folder: "member" }, maxAge: view.memberAge }),
        f.sourceId,
        f.deviceId,
      );
  expect(
    await f.page({
      presentExternalIds: undefined,
      deletedExternalIds: ["held"],
      snapshotParamsFingerprint: sourceParamsFingerprint({ folder: "member" }, view.expected),
    }),
  ).toMatchObject({ tombstonedDeleted: 1 });
});

test("a global age revision inside the SQLite writer rolls back rows, tombstones and cursor", async () => {
  const f = fixture("1d");
  f.db.function("change_factory_age", () => {
    f.setMaxAge("2d");
    return 0;
  });
  f.db.exec(
    "CREATE TRIGGER change_factory_age AFTER INSERT ON documents WHEN NEW.external_id='new-content' BEGIN SELECT change_factory_age(); END",
  );
  expect(
    await f.page({
      presentExternalIds: undefined,
      deletedExternalIds: ["held"],
      documents: [f.doc("new-content")],
      snapshotParamsFingerprint: sourceParamsFingerprint({ folder: "member" }, "1d"),
    }),
  ).toMatchObject({ rejected: true, reason: "parameters", ingested: 0, tombstonedDeleted: 0 });
  expect(
    f.db.prepare("SELECT external_id FROM documents ORDER BY external_id").pluck().all(),
  ).toEqual(["held", "other"]);
  expect(getSyncState(f.db, f.sourceId)).toBeNull();
});
