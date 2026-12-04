// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath
import { randomUUID } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { sourceParamsFingerprint } from "@omnesis/core";
import { encodeRowKey, type AnalyticsTableSchema } from "@omnesis/source-sdk";
import { captureAbsenceImportPolicy } from "../../absence/import-window.js";
import { AnalyticsDb } from "../../analytics-db.js";
import { createDatabase } from "../../db.js";
import { AnalyticsService, type AnalyticsReplicaLedger } from "./AnalyticsService.js";
import { beginSyncAttempt } from "../../data/repositories/SyncStateRepository.js";
import { preparePendingSourcePage } from "../../data/repositories/PendingSourcePageRepository.js";
import {
  recordDeletionClaims,
  recordPresenceClaims,
  listClaimedExternalIds,
} from "../../data/repositories/ReplicaDeletionClaimRepository.js";
import {
  analyticsClaimNamespace,
  listAnalyticsOmissionCandidates,
  judgeAnalyticsTombstones,
  recordAnalyticsPresence,
  recordAnalyticsRestorerOmissions,
} from "../../data/repositories/AnalyticsReplicaClaimRepository.js";
const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const close of cleanup.splice(0)) await close();
});
const schema: AnalyticsTableSchema = {
  tableName: "fixture_metrics",
  displayName: "Fictional metrics",
  description: "Invented measurements",
  columns: [
    { name: "id", type: "VARCHAR", description: "ID" },
    { name: "value", type: "DOUBLE", description: "Value" },
  ],
  primaryKey: ["id"],
  semanticTimeColumn: null,
  record: { titleColumns: ["id"], keyColumns: ["id", "value"] },
};
async function fixture(maxAge?: string) {
  const dir = mkdtempSync(join(tmpdir(), "omnesis-analytics-binding-"));
  const db = createDatabase(":memory:");
  const analytics = new AnalyticsDb(join(dir, "analytics.duckdb"));
  cleanup.push(async () => {
    try {
      await analytics.close();
    } finally {
      db.close();
    }
    await rm(dir, { recursive: true, force: true });
  });
  await analytics.open();
  const sourceId = "fixture:analytics",
    deviceId = "member";
  db.exec(
    `INSERT INTO devices(id,name,kind,paired_at) VALUES('owner','Owner','collector',1),('member','Member','collector',1); INSERT INTO sources(id,type,account_id,device_id,multi_device_mode,created_at,updated_at,config) VALUES('fixture:analytics','fixture','analytics','owner','exclusive',1,1,'{"params":{"folder":"shared"}}'); INSERT INTO source_devices(source_id,device_id,config_override,added_at) VALUES('fixture:analytics','member','{"params":{"folder":"member"}}',1)`,
  );
  const epoch = beginSyncAttempt(db, sourceId);
  const hash = sourceParamsFingerprint({ folder: "member" });
  const policy = { minObservations: 3, minAgeMs: 300, maxMarksPerSnapshot: 200 };
  const ledger: AnalyticsReplicaLedger = {
    cursorRows: () => [""],
    omissionCandidates: async (...args) => listAnalyticsOmissionCandidates(db, ...args),
    claimedKeys: async (source, table, keys) =>
      listClaimedExternalIds(db, analyticsClaimNamespace(table), source, keys),
    judgeTombstones: async (args) => judgeAnalyticsTombstones(db, args),
    recordPresence: async (args) => recordAnalyticsPresence(db, args),
    recordRestorerOmissions: async (args) => recordAnalyticsRestorerOmissions(db, args),
  };
  let config = maxAge === undefined ? {} : { sources: { default: { maxAge } } };
  const revision = new Int32Array(new SharedArrayBuffer(4));
  const setMaxAge = (age: string) => {
    config = { sources: { default: { maxAge: age } } };
    Atomics.add(revision, 0, 1);
  };
  const service = new AnalyticsService(
    analytics,
    undefined,
    false,
    () => epoch,
    undefined,
    () => policy,
    ledger,
    undefined,
    db,
    () =>
      captureAbsenceImportPolicy(config, {
        buffer: revision.buffer,
        revision: Atomics.load(revision, 0),
      }),
  );
  await service.ingest({
    sourceId,
    tableName: schema.tableName,
    schema,
    records: [
      { id: "held", value: 1 },
      { id: "other", value: 2 },
    ],
    writeEpoch: epoch,
  });
  const change = () =>
    db
      .prepare("UPDATE source_devices SET config_override=? WHERE source_id=? AND device_id=?")
      .run('{"params":{"folder":"changed"}}', sourceId, deviceId);
  const page = (extra: Record<string, unknown> = {}) =>
    service.ingest({
      sourceId,
      tableName: schema.tableName,
      records: [],
      presentIds: [],
      writeEpoch: epoch,
      snapshotDeviceId: deviceId,
      snapshotParamsFingerprint: hash,
      ...extra,
    });
  const absences = () =>
    analytics
      .executeQuery("SELECT key_value,observations FROM _analytics_absences ORDER BY key_value")
      .then((result) => result.rows);
  return {
    db,
    analytics,
    service,
    sourceId,
    deviceId,
    epoch,
    hash,
    setMaxAge,
    policy,
    ledger,
    page,
    change,
    absences,
  };
}
test.each(["presentIds", "presentKeys"])(
  "stale structured %s proof is withheld while healthy rows progress",
  async (spelling) => {
    const f = await fixture();
    f.change();
    const result = await f.page({
      presentIds: undefined,
      [spelling]: [],
      records: [{ id: "new-row", value: 3 }],
    });
    expect(result).toMatchObject({ ingested: 1, reconcileDeferred: true });
    expect(await f.absences()).toEqual([]);
    expect(
      (await f.analytics.executeQuery("SELECT id FROM fixture_metrics ORDER BY id")).rows,
    ).toEqual([["held"], ["new-row"], ["other"]]);
  },
);
test("analytics snapshots use the authenticated member overlay on a shared cursor", async () => {
  const f = await fixture();
  await f.page();
  expect(await f.absences()).toHaveLength(2);
});
test.each(["mark", "clear"])(
  "a config change after analytics reader planning withholds snapshot %s effects",
  async (effect) => {
    const f = await fixture();
    if (effect === "clear") await f.page();
    const before = await f.absences();
    const pool = (f.analytics as any).pool;
    const write = pool.serializeWrite.bind(pool);
    let count = 0;
    vi.spyOn(pool, "serializeWrite").mockImplementation((fn: any) => {
      if (++count === 2) f.change();
      return write(fn);
    });
    const result = await f.page({
      records: [{ id: "new-row", value: 3 }],
      presentIds: effect === "clear" ? ["held", "other"] : [],
    });
    expect(result).toMatchObject({ ingested: 1, reconcileDeferred: true });
    expect(await f.absences()).toEqual(before);
    expect(
      (await f.analytics.executeQuery("SELECT id FROM fixture_metrics WHERE id='new-row'")).rows,
    ).toEqual([["new-row"]]);
  },
);
test("a config change during the snapshot write rolls back evidence without rolling back healthy rows", async () => {
  const f = await fixture();
  const store = (f.analytics as any).absences;
  const reconcile = store.reconcile.bind(store);
  vi.spyOn(store, "reconcile").mockImplementation(async (...args: any[]) => {
    const outcome = await reconcile(...args);
    f.change();
    return outcome;
  });
  const result = await f.page({ records: [{ id: "new-row", value: 3 }] });
  expect(result).toMatchObject({ ingested: 1, reconcileDeferred: true });
  expect(await f.absences()).toEqual([]);
  expect(
    (await f.analytics.executeQuery("SELECT id FROM fixture_metrics WHERE id='new-row'")).rows,
  ).toEqual([["new-row"]]);
});
test("legacy structured pending snapshots without a factory hash retain their meaning", async () => {
  const f = await fixture();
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
        analytics: [{ tableName: schema.tableName, presentIds: [] }],
      },
    },
  });
  const result = await f.page({
    pendingPageId: id,
    writeOrdinal: 0,
    snapshotParamsFingerprint: undefined,
  });
  expect(result.reconcileDeferred).toBeUndefined();
  expect(await f.absences()).toHaveLength(2);
});
test("a structured pending snapshot cannot be relabelled with the latest factory hash", async () => {
  const f = await fixture();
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
        snapshotParamsFingerprint: sourceParamsFingerprint({ folder: "old" }),
        analytics: [{ tableName: schema.tableName, presentIds: [] }],
      },
    },
  });
  const result = await f.page({ pendingPageId: id, writeOrdinal: 0 });
  expect(result.reconcileDeferred).toBe(true);
  expect(await f.absences()).toEqual([]);
});
test.each(["named", "omitted"])(
  "a stale analytics restorer snapshot cannot mutate %s dispute evidence or replay old intents",
  async (kind) => {
    const f = await fixture();
    const namespace = analyticsClaimNamespace(schema.tableName);
    const key = encodeRowKey(["id"], { id: "held" });
    recordDeletionClaims(f.db, namespace, f.sourceId, "owner", [key], 1);
    recordPresenceClaims(f.db, namespace, f.sourceId, f.deviceId, [key], 2);
    await f.page({ replicaClaimDeviceId: f.deviceId, deletionAuthority: false });
    const before = f.db
      .prepare("SELECT * FROM replica_deletion_claims ORDER BY external_id,device_id")
      .all();
    const original = f.ledger.recordRestorerOmissions;
    vi.spyOn(f.ledger, "recordRestorerOmissions").mockImplementation(async (args) => {
      f.change();
      return original(args);
    });
    const result = await f.page({
      replicaClaimDeviceId: f.deviceId,
      deletionAuthority: false,
      presentIds: kind === "named" ? ["held"] : [],
    });
    expect(result.reconcileDeferred).toBe(true);
    expect(
      f.db.prepare("SELECT * FROM replica_deletion_claims ORDER BY external_id,device_id").all(),
    ).toEqual(before);
  },
);

test("a stale structured snapshot cannot replay a durable matured-key receipt", async () => {
  const f = await fixture();
  const namespace = analyticsClaimNamespace(schema.tableName);
  const key = encodeRowKey(["id"], { id: "held" });
  recordDeletionClaims(f.db, namespace, f.sourceId, f.deviceId, [key], 1);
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
        snapshotParamsFingerprint: f.hash,
        analytics: [{ tableName: schema.tableName, presentIds: [] }],
      },
    },
  });
  f.db
    .prepare(
      "INSERT INTO pending_source_page_observations(page_id,ordinal,matured_keys) VALUES(?,?,?)",
    )
    .run(id, 0, JSON.stringify([key]));
  f.change();
  expect(
    recordAnalyticsRestorerOmissions(f.db, {
      sourceId: f.sourceId,
      tableName: schema.tableName,
      deviceId: f.deviceId,
      observation: { pageId: id, ordinal: 0 },
      snapshot: {
        named: [],
        omitted: [key],
        snapshotParamsBinding: { fingerprint: f.hash, deviceId: f.deviceId },
      },
      absencePolicy: f.policy,
      now: 10000,
    }),
  ).toEqual([]);
  expect(
    f.db
      .prepare("SELECT matured_keys FROM pending_source_page_observations WHERE page_id=?")
      .pluck()
      .get(id),
  ).toBe(JSON.stringify([key]));
  expect(
    (await f.analytics.executeQuery("SELECT id FROM fixture_metrics WHERE id='held'")).rows,
  ).toEqual([["held"]]);
});

test.each(
  ["stale", "current", "legacy", "positive-only"].flatMap((mode) =>
    ["deletedIds", "deletedKeys"].map((spelling) => ({ mode, spelling })),
  ),
)(
  "explicit analytics tombstones use captured factory binding ($mode/$spelling)",
  async ({ mode, spelling }) => {
    const f = await fixture();
    if (mode !== "current") f.change();
    const tombstone =
      mode === "positive-only"
        ? {}
        : spelling === "deletedIds"
          ? { deletedIds: ["held"] }
          : { deletedKeys: [{ id: "held" }] };
    const result = await f.page({
      ...tombstone,
      presentIds: undefined,
      records: [{ id: "new-row", value: 3 }],
      snapshotParamsFingerprint: mode === "legacy" ? undefined : f.hash,
    });
    if (mode === "stale") {
      expect(result).toMatchObject({
        rejected: true,
        reason: "parameters",
        ingested: 0,
        deleted: 0,
      });
      expect(
        (await f.analytics.executeQuery("SELECT id FROM fixture_metrics ORDER BY id")).rows,
      ).toEqual([["held"], ["other"]]);
    } else {
      expect(result).toMatchObject({ ingested: 1, deleted: mode === "positive-only" ? 0 : 1 });
      expect(
        (await f.analytics.executeQuery("SELECT id FROM fixture_metrics ORDER BY id")).rows,
      ).toEqual(
        mode === "positive-only" ? [["held"], ["new-row"], ["other"]] : [["new-row"], ["other"]],
      );
    }
  },
);

test("a parameter change during analytics replica reader planning rejects data and tombstones together", async () => {
  const f = await fixture();
  const read = f.ledger.omissionCandidates;
  vi.spyOn(f.ledger, "omissionCandidates").mockImplementation(async (...args) => {
    const keys = await read(...args);
    f.change();
    return keys;
  });
  expect(
    await f.page({
      replicaClaimDeviceId: f.deviceId,
      deletionAuthority: true,
      deletedIds: ["held"],
      records: [{ id: "new-row", value: 3 }],
    }),
  ).toMatchObject({ rejected: true, reason: "parameters", ingested: 0, deleted: 0 });
  expect(
    (await f.analytics.executeQuery("SELECT id FROM fixture_metrics ORDER BY id")).rows,
  ).toEqual([["held"], ["other"]]);
});
test("a parameter change inside the analytics data writer rolls back rows, tombstones and its receipt", async () => {
  const f = await fixture();
  const tables = (f.analytics as any).tables;
  const insert = tables.insertRecordsOnConnection.bind(tables);
  vi.spyOn(tables, "insertRecordsOnConnection").mockImplementation(async (...args: any[]) => {
    const count = await insert(...args);
    f.change();
    return count;
  });
  const id = randomUUID();
  preparePendingSourcePage(f.db, {
    id,
    sourceId: f.sourceId,
    cursorRow: "",
    deviceId: f.deviceId,
    writeEpoch: f.epoch,
    payload: { result: { snapshotParamsFingerprint: f.hash, cursor: {}, hasMore: false } },
  });
  expect(
    await f.page({
      pendingPageId: id,
      writeOrdinal: 0,
      presentIds: undefined,
      deletedIds: ["held"],
      records: [{ id: "new-row", value: 3 }],
    }),
  ).toMatchObject({ rejected: true, reason: "parameters", ingested: 0, deleted: 0 });
  expect(
    (await f.analytics.executeQuery("SELECT id FROM fixture_metrics ORDER BY id")).rows,
  ).toEqual([["held"], ["other"]]);
  expect(
    (
      await f.analytics.executeQuery(
        "SELECT count(*) FROM _omnesis_internal.analytics_page_receipts",
      )
    ).rows,
  ).toEqual([[0]]);
});
test("a committed analytics negative receipt replays after parameter change without deleting a restored row", async () => {
  const f = await fixture();
  const id = randomUUID();
  const body = {
    snapshotParamsFingerprint: f.hash,
    deletedIds: ["held"],
    records: [{ id: "new-row", value: 3 }],
    presentIds: undefined,
    pendingPageId: id,
    writeOrdinal: 0,
  };
  preparePendingSourcePage(f.db, {
    id,
    sourceId: f.sourceId,
    cursorRow: "",
    deviceId: f.deviceId,
    writeEpoch: f.epoch,
    payload: { result: { snapshotParamsFingerprint: f.hash, cursor: {}, hasMore: false } },
  });
  expect(await f.page(body)).toMatchObject({ ingested: 1, deleted: 1 });
  f.change();
  await f.analytics.ingestPage({
    sourceId: f.sourceId,
    tableName: schema.tableName,
    records: [{ id: "held", value: 4 }],
  });
  const replay = await f.page(body);
  expect(replay).toMatchObject({ ingested: 1, deleted: 1 });
  expect(replay.rejected).toBeUndefined();
  expect(
    (await f.analytics.executeQuery("SELECT id FROM fixture_metrics WHERE id='held'")).rows,
  ).toEqual([["held"]]);
});

test.each(["unlimited-old", "current-limited"])(
  "analytics explicit negative requires matching constructor age (%s)",
  async (mode) => {
    const f = await fixture("1d");
    const result = await f.page({
      presentIds: undefined,
      deletedIds: ["held"],
      records: [{ id: "new-row", value: 3 }],
      snapshotParamsFingerprint: sourceParamsFingerprint(
        { folder: "member" },
        mode === "current-limited" ? "1d" : undefined,
      ),
    });
    if (mode === "unlimited-old") {
      expect(result).toMatchObject({
        rejected: true,
        reason: "parameters",
        ingested: 0,
        deleted: 0,
      });
      expect(
        (await f.analytics.executeQuery("SELECT id FROM fixture_metrics ORDER BY id")).rows,
      ).toEqual([["held"], ["other"]]);
    } else expect(result).toMatchObject({ ingested: 1, deleted: 1 });
  },
);
test("a global age revision during analytics data write rolls back the uncommitted negative page", async () => {
  const f = await fixture("1d");
  const tables = (f.analytics as any).tables;
  const insert = tables.insertRecordsOnConnection.bind(tables);
  vi.spyOn(tables, "insertRecordsOnConnection").mockImplementation(async (...args: any[]) => {
    const count = await insert(...args);
    f.setMaxAge("2d");
    return count;
  });
  expect(
    await f.page({
      presentIds: undefined,
      deletedIds: ["held"],
      records: [{ id: "new-row", value: 3 }],
      snapshotParamsFingerprint: sourceParamsFingerprint({ folder: "member" }, "1d"),
    }),
  ).toMatchObject({ rejected: true, reason: "parameters", ingested: 0, deleted: 0 });
  expect(
    (await f.analytics.executeQuery("SELECT id FROM fixture_metrics ORDER BY id")).rows,
  ).toEqual([["held"], ["other"]]);
});
