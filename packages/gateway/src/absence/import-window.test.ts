// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { SourceType, AccountId, continuationExternalId, type DocumentInput } from "@omnesis/types";
import { getSyncState } from "../data/repositories/SyncStateRepository.js";
import {
  preparePendingSourcePage,
  getPendingSourcePage,
} from "../data/repositories/PendingSourcePageRepository.js";
import {
  applyReplicaOmissions,
  upsertWithCursor,
} from "../data/repositories/DocumentRepository.js";
import {
  recordDeletionClaims,
  recordPresenceClaims,
  recordRestorerOmissions,
} from "../data/repositories/ReplicaDeletionClaimRepository.js";
import { createDevice } from "../data/repositories/DeviceRepository.js";
import { createSource } from "../data/repositories/SourceRepository.js";
import {
  computeSnapshotAbsencePlan,
  applySnapshotAbsencePlan,
  listDueAbsences,
  sweepDueAbsences,
  countPendingAbsences,
} from "../data/repositories/AbsenceRepository.js";
import { createDatabase, upsertDocuments, deleteWholeDocumentsByIds } from "../db.js";
import { planRestorerSnapshot } from "./restorer-snapshot.js";
import {
  IMPORT_PROTECTED_IDS_SQL,
  resolveAbsenceImportWindow,
  type AbsenceImportPolicy,
} from "./import-window.js";

const PROVIDER = "fictional";
const SOURCE = "fictional:local";
const DAY = 86400000;
const NOW = Date.parse("2026-06-01T00:00:00Z");
const POLICY = { minObservations: 3, minAgeMs: DAY, maxMarksPerSnapshot: 10000 };
const limited: AbsenceImportPolicy = { config: { sources: { default: { maxAge: "30d" } } } };
let db: ReturnType<typeof createDatabase>;

function doc(id: string, createdAt = "2020-01-01T00:00:00Z", type = "file"): DocumentInput {
  return {
    providerId: PROVIDER,
    sourceId: SOURCE,
    externalId: id,
    title: id,
    content: "invented content",
    contentHash: id,
    sourceCreatedAt: createdAt,
    sourceUpdatedAt: createdAt,
    metadata: { documentType: type },
  } as DocumentInput;
}
function observe(
  now: number,
  importPolicy?: AbsenceImportPolicy,
  membershipCoverage?: "all-history",
) {
  const plan = computeSnapshotAbsencePlan(db, PROVIDER, SOURCE, [], POLICY, {
    now,
    importPolicy,
    membershipCoverage,
  });
  return { plan, applied: applySnapshotAbsencePlan(db, plan) };
}
function ageAbsences() {
  for (let i = 0; i < 3; i++) observe(NOW + i * DAY);
}
/** Sweep what is due; `only` hands the sweep the absences of those documents alone. */
function sweep(importPolicy?: AbsenceImportPolicy, only?: readonly string[]) {
  const now = NOW + 3 * DAY;
  const due = listDueAbsences(db, {
    dueBefore: now - DAY,
    minObservations: 3,
    limit: 200,
    importPolicy,
  }).filter((row) => only === undefined || only.includes(row.externalId));
  return sweepDueAbsences(
    db,
    due.map((row) => row.documentId),
    {
      minObservations: 3,
      dueBefore: now - DAY,
      now,
      importWindows: due.flatMap((row) => (row.importWindow ? [row.importWindow] : [])),
      deleteDocumentsByIds: deleteWholeDocumentsByIds,
    },
  );
}
/** The parts of one split document, first part first. */
function split(base: string, parts: number, createdAt?: string): DocumentInput[] {
  return Array.from({ length: parts }, (_, index) => ({
    ...doc(continuationExternalId(base, index + 1), createdAt),
    continuation: { of: base, part: index + 1, parts },
  }));
}
function remaining() {
  return db.prepare("SELECT external_id FROM documents ORDER BY external_id").all();
}
function register(config: Record<string, unknown>) {
  const device = createDevice(db, { name: "Fixture", kind: "collector" });
  createSource(db, {
    type: SourceType("fictional"),
    accountId: AccountId("local"),
    deviceId: device.id,
    config,
  });
}

beforeEach(() => {
  vi.spyOn(Date, "now").mockReturnValue(NOW);
  db = createDatabase(":memory:");
});
afterEach(() => {
  if (db.open) db.close();
  vi.restoreAllMocks();
});

test("filtered snapshots never delete retained history while observable omissions still mature", () => {
  upsertDocuments(db, [doc("old"), doc("new", "2026-05-20T00:00:00Z")]);
  for (let i = 0; i < 3; i++) {
    const { plan } = observe(NOW + i * DAY, limited);
    expect(plan.mark.map((row) => row.externalId)).toEqual(["new"]);
  }
  expect(sweep(limited).deletedDocumentIds).toHaveLength(1);
  expect(remaining()).toEqual([{ external_id: "old" }]);
});

test("sweeping one part of a split document inside the window deletes every part of it", () => {
  const recent = split("recent", 3, "2026-05-20T00:00:00Z");
  upsertDocuments(db, [...recent, doc("new", "2026-05-21T00:00:00Z")]);
  for (let i = 0; i < 3; i++) observe(NOW + i * DAY, limited);

  // A later part's absence, handed over alone, deletes nothing while the
  // document it continues is stored.
  expect(sweep(limited, [recent[1]!.externalId]).deletedDocumentIds).toEqual([]);
  expect(remaining()).toHaveLength(4);

  // The first part's absence, and no other, takes the whole.
  expect(sweep(limited, [recent[0]!.externalId]).deletedDocumentIds).toHaveLength(3);
  expect(remaining()).toEqual([{ external_id: "new" }]);
});

test("a split document older than the window keeps every part, whichever part is swept", () => {
  const old = split("old", 3);
  upsertDocuments(db, old);
  ageAbsences();

  for (const part of old) {
    expect(sweep(limited, [part.externalId]).deletedDocumentIds).toEqual([]);
  }
  expect(remaining()).toEqual(old.map((part) => ({ external_id: part.externalId })));
});

test("narrowing maxAge revokes existing due absences even without another source snapshot", () => {
  upsertDocuments(db, [doc("old")]);
  ageAbsences();
  expect(countPendingAbsences(db)).toBe(1);
  expect(sweep(limited).deletedDocumentIds).toEqual([]);
  expect(countPendingAbsences(db)).toBe(0);
  expect(remaining()).toEqual([{ external_id: "old" }]);
  observe(NOW + 4 * DAY);
  expect(sweep().deletedDocumentIds).toEqual([]);
});

test("a protected snapshot clears prior evidence and widening earns a fresh deadline", () => {
  upsertDocuments(db, [doc("old")]);
  ageAbsences();
  expect(observe(NOW + 3 * DAY, limited).applied.cleared).toBe(1);
  expect(observe(NOW + 4 * DAY).applied.marked).toBe(1);
  expect(sweep().deletedDocumentIds).toEqual([]);
});

test("contacts are observable outside maxAge, matching ingestion's exemption", () => {
  upsertDocuments(db, [doc("contact", undefined, "contact"), doc("file")]);
  expect(observe(NOW, limited).plan.mark.map((row) => row.externalId)).toEqual(["contact"]);
});

test.each(["30d", "unlimited"])("source row %s overrides broader configuration", (maxAge) => {
  register({ maxAge });
  upsertDocuments(db, [doc("old", maxAge === "30d" ? "2026-05-20T00:00:00Z" : undefined)]);
  const policy: AbsenceImportPolicy = {
    config: { dataRetention: { maxAge: "1d" }, sources: { fictional: { maxAge: "1d" } } },
  };
  expect(observe(NOW, policy).plan.mark).toHaveLength(1);
});

test("a source config edit between plan and apply revokes the reader's authority", () => {
  register({});
  upsertDocuments(db, [doc("old")]);
  const plan = computeSnapshotAbsencePlan(db, PROVIDER, SOURCE, [], POLICY, {
    importPolicy: { config: {} },
  });
  db.prepare("UPDATE sources SET config = ? WHERE id = ?").run(
    JSON.stringify({ maxAge: "30d" }),
    SOURCE,
  );
  expect(applySnapshotAbsencePlan(db, plan)).toEqual({ marked: 0, cleared: 0 });
});

test("a shared config revision revokes queued plans and due deletion batches", () => {
  upsertDocuments(db, [doc("old")]);
  ageAbsences();
  const revision = new Int32Array(new SharedArrayBuffer(4));
  const policy = { config: {}, authority: { buffer: revision.buffer, revision: 0 } };
  const plan = computeSnapshotAbsencePlan(db, PROVIDER, SOURCE, [], POLICY, {
    now: NOW + 4 * DAY,
    importPolicy: policy,
  });
  const due = listDueAbsences(db, {
    dueBefore: NOW + 2 * DAY,
    minObservations: 3,
    limit: 200,
    importPolicy: policy,
  });
  Atomics.store(revision, 0, 1);
  expect(applySnapshotAbsencePlan(db, plan)).toEqual({ marked: 0, cleared: 0 });
  expect(
    sweepDueAbsences(
      db,
      due.map((row) => row.documentId),
      {
        minObservations: 3,
        dueBefore: NOW + 2 * DAY,
        now: NOW + 3 * DAY,
        importWindows: due.map((row) => row.importWindow!),
        deleteDocumentsByIds: deleteWholeDocumentsByIds,
      },
    ).deletedDocumentIds,
  ).toEqual([]);
  expect(remaining()).toHaveLength(1);
});

test("a source row edit also revokes a queued due deletion batch", () => {
  register({});
  upsertDocuments(db, [doc("old")]);
  ageAbsences();
  const due = listDueAbsences(db, {
    dueBefore: NOW + 2 * DAY,
    minObservations: 3,
    limit: 200,
    importPolicy: { config: {} },
  });
  db.prepare("UPDATE sources SET config = ? WHERE id = ?").run(
    JSON.stringify({ maxAge: "30d" }),
    SOURCE,
  );
  expect(
    sweepDueAbsences(
      db,
      due.map((row) => row.documentId),
      {
        minObservations: 3,
        dueBefore: NOW + 2 * DAY,
        now: NOW + 3 * DAY,
        importWindows: due.map((row) => row.importWindow!),
        deleteDocumentsByIds: deleteWholeDocumentsByIds,
      },
    ).deletedDocumentIds,
  ).toEqual([]);
});

test("a restorer's filtered omission resets prior evidence instead of maturing a deletion verdict", () => {
  upsertDocuments(db, [doc("old")]);
  recordDeletionClaims(db, PROVIDER, SOURCE, "member-a", ["old"], NOW);
  recordPresenceClaims(db, PROVIDER, SOURCE, "member-b", ["old"], NOW + 1);
  const omissionPolicy = { minObservations: 3, minAgeMs: DAY, spacingMs: DAY / 3 };
  for (let i = 0; i < 3; i++)
    recordRestorerOmissions(
      db,
      PROVIDER,
      SOURCE,
      "member-b",
      { named: [], omitted: ["old"] },
      omissionPolicy,
      NOW + (i * DAY) / 3,
    );
  const importWindow = resolveAbsenceImportWindow(db, SOURCE, limited);
  expect(
    recordRestorerOmissions(
      db,
      PROVIDER,
      SOURCE,
      "member-b",
      planRestorerSnapshot(db, PROVIDER, SOURCE, "member-b", [], {
        config: importWindow.cutoff === null ? {} : limited.config,
        authority: importWindow.authority,
      }),
      omissionPolicy,
      NOW + 2 * DAY,
    ),
  ).toEqual([]);
  expect(
    db.prepare("SELECT omissions FROM replica_deletion_claims WHERE device_id='member-b'").get(),
  ).toEqual({ omissions: 0 });
  expect(
    recordRestorerOmissions(
      db,
      PROVIDER,
      SOURCE,
      "member-b",
      { named: [], omitted: ["old"] },
      omissionPolicy,
      NOW + 3 * DAY,
    ),
  ).toEqual([]);
});

test("a revision change during deletion rolls back documents, audit and cascades", () => {
  upsertDocuments(db, [doc("old")]);
  ageAbsences();
  const revision = new Int32Array(new SharedArrayBuffer(4));
  const due = listDueAbsences(db, {
    dueBefore: NOW + 2 * DAY,
    minObservations: 3,
    limit: 200,
    importPolicy: { config: {}, authority: { buffer: revision.buffer, revision: 0 } },
  });
  const outcome = sweepDueAbsences(
    db,
    due.map((row) => row.documentId),
    {
      minObservations: 3,
      dueBefore: NOW + 2 * DAY,
      now: NOW + 3 * DAY,
      importWindows: due.map((row) => row.importWindow!),
      deleteDocumentsByIds: (database, ids) => {
        const removed = deleteWholeDocumentsByIds(database, ids);
        Atomics.store(revision, 0, 1);
        return removed;
      },
    },
  );
  expect(outcome.deletedDocumentIds).toEqual([]);
  expect(remaining()).toEqual([{ external_id: "old" }]);
  expect(db.prepare("SELECT COUNT(*) AS n FROM snapshot_absence_deletions").get()).toEqual({
    n: 0,
  });
  expect(db.prepare("SELECT COUNT(*) AS n FROM snapshot_absence_cascade_outbox").get()).toEqual({
    n: 0,
  });
});

test("member-local unlimited wins over the source limit and a changed overlay revokes queued work", () => {
  register({ maxAge: "30d" });
  upsertDocuments(db, [doc("old")]);
  const member = db
    .prepare<[], { device_id: string }>(
      "SELECT device_id FROM source_devices WHERE source_id = 'fictional:local'",
    )
    .get()!;
  db.prepare("UPDATE source_devices SET config_override=? WHERE source_id=? AND device_id=?").run(
    '{"maxAge":"unlimited"}',
    SOURCE,
    member.device_id,
  );
  const plan = computeSnapshotAbsencePlan(db, PROVIDER, SOURCE, [], POLICY, {
    importPolicy: limited,
    observedBy: member.device_id,
  });
  expect(plan.mark).toHaveLength(1);
  db.prepare("UPDATE source_devices SET config_override=? WHERE source_id=? AND device_id=?").run(
    '{"maxAge":"30d"}',
    SOURCE,
    member.device_id,
  );
  expect(applySnapshotAbsencePlan(db, plan)).toEqual({ marked: 0, cleared: 0 });
});

test("a new observer between due selection and deletion requires fresh import authority", () => {
  upsertDocuments(db, [doc("old")]);
  ageAbsences();
  const due = listDueAbsences(db, {
    dueBefore: NOW + 2 * DAY,
    minObservations: 3,
    limit: 200,
    importPolicy: { config: {} },
  });
  db.prepare("UPDATE document_absences SET observed_by = 'new-member'").run();
  expect(
    sweepDueAbsences(
      db,
      due.map((row) => row.documentId),
      {
        minObservations: 3,
        dueBefore: NOW + 2 * DAY,
        now: NOW + 3 * DAY,
        importWindows: due.map((row) => row.importWindow!),
        deleteDocumentsByIds: deleteWholeDocumentsByIds,
      },
    ).deletedDocumentIds,
  ).toEqual([]);
  expect(remaining()).toHaveLength(1);
});

test("a revision change while recording marks rolls the snapshot evidence back", () => {
  upsertDocuments(db, [doc("old")]);
  const revision = new Int32Array(new SharedArrayBuffer(4));
  const plan = computeSnapshotAbsencePlan(db, PROVIDER, SOURCE, [], POLICY, {
    importPolicy: { config: {}, authority: { buffer: revision.buffer, revision: 0 } },
    observationId: "fixture-observation",
  });
  db.function("revoke_import_authority", () => Atomics.store(revision, 0, 1));
  db.exec(
    "CREATE TEMP TRIGGER revoke_import AFTER INSERT ON document_absences BEGIN SELECT revoke_import_authority(); END",
  );
  expect(applySnapshotAbsencePlan(db, plan)).toEqual({ marked: 0, cleared: 0 });
  expect(countPendingAbsences(db)).toBe(0);
  expect(db.prepare("SELECT COUNT(*) AS n FROM document_absence_observations").get()).toEqual({
    n: 0,
  });
});

test.each(["file", "contact"])(
  "replicated omission deletion honors the import window and contact exemption (%s)",
  (type) => {
    upsertDocuments(db, [doc("old", undefined, type)]);
    recordDeletionClaims(db, PROVIDER, SOURCE, "member-a", ["old"], NOW);
    recordPresenceClaims(db, PROVIDER, SOURCE, "member-b", ["old"], NOW + 1);
    const importWindow = resolveAbsenceImportWindow(db, SOURCE, limited);
    const deleted: string[] = [];
    for (let i = 0; i < 4; i++) {
      vi.mocked(Date.now).mockReturnValue(NOW + i * DAY);
      deleted.push(
        ...applyReplicaOmissions(db, {
          providerId: PROVIDER,
          sourceId: SOURCE,
          deviceId: "member-b",
          restorerSnapshot: planRestorerSnapshot(db, PROVIDER, SOURCE, "member-b", [], {
            config: importWindow.cutoff === null ? {} : limited.config,
            authority: importWindow.authority,
          }),
          absencePolicy: POLICY,
          cursorRow: "",
          streamId: "",
        }).deletedDocumentIds,
      );
    }
    expect(deleted).toHaveLength(type === "contact" ? 1 : 0);
    expect(remaining()).toHaveLength(type === "contact" ? 0 : 1);
  },
);

test("snapshot protection reads dates and contact types through covering indexes", () => {
  const plan = db
    .prepare<[string, string], { detail: string }>(`EXPLAIN QUERY PLAN ${IMPORT_PROTECTED_IDS_SQL}`)
    .all(SOURCE, "2026-01-01")
    .map((row) => row.detail)
    .join("\n");
  expect(plan).toContain("COVERING INDEX idx_documents_source_created_revision");
  expect(plan).toContain("idx_documents_id_document_type");
  expect(plan).not.toMatch(/SCAN (?:d|t)(?:$|\s)/m);
});

test("a revision change during a non-maturing restorer omission rolls back evidence and cursor", () => {
  upsertDocuments(db, [doc("old")]);
  recordDeletionClaims(db, PROVIDER, SOURCE, "member-a", ["old"], NOW);
  recordPresenceClaims(db, PROVIDER, SOURCE, "member-b", ["old"], NOW + 1);
  upsertWithCursor(db, {
    providerId: PROVIDER,
    sourceId: SOURCE,
    cursor: { page: 1 },
    hasMore: false,
  });
  const priorCursor = getSyncState(db, SOURCE);
  const revision = new Int32Array(new SharedArrayBuffer(4));
  const importWindow = resolveAbsenceImportWindow(db, SOURCE, {
    config: {},
    authority: { buffer: revision.buffer, revision: 0 },
  });
  db.function("revoke_restorer_import_authority", () => Atomics.store(revision, 0, 1));
  db.exec(
    "CREATE TEMP TRIGGER revoke_restorer_import AFTER UPDATE OF omissions ON replica_deletion_claims BEGIN SELECT revoke_restorer_import_authority(); END",
  );
  expect(() =>
    upsertWithCursor(db, {
      providerId: PROVIDER,
      sourceId: SOURCE,
      cursor: { page: 2 },
      hasMore: false,
      replicaClaimDeviceId: "member-b",
      absencePolicy: POLICY,
      restorerSnapshot: planRestorerSnapshot(db, PROVIDER, SOURCE, "member-b", [], {
        config: importWindow.cutoff === null ? {} : limited.config,
        authority: importWindow.authority,
      }),
    }),
  ).toThrow("Import window changed");
  expect(
    db
      .prepare(
        "SELECT omissions, first_omitted_at, last_omitted_at FROM replica_deletion_claims WHERE device_id = 'member-b'",
      )
      .get(),
  ).toEqual({ omissions: 0, first_omitted_at: null, last_omitted_at: null });
  expect(getSyncState(db, SOURCE)).toEqual(priorCursor);
  expect(remaining()).toEqual([{ external_id: "old" }]);
});

test("full-history omissions earn deletion outside the import window, while legacy observations add no evidence", () => {
  upsertDocuments(db, [doc("old")]);
  observe(NOW, limited, "all-history");
  expect(countPendingAbsences(db)).toBe(1);
  for (let i = 1; i < 4; i++) observe(NOW + i * DAY, limited);
  expect(
    db.prepare("SELECT observations, membership_coverage FROM document_absences").get(),
  ).toEqual({ observations: 1, membership_coverage: "all-history" });
  expect(sweep(limited).deletedDocumentIds).toEqual([]);
  observe(NOW + DAY, limited, "all-history");
  observe(NOW + 2 * DAY, limited, "all-history");
  expect(sweep(limited).deletedDocumentIds).toHaveLength(1);
});

test("certified membership cannot inherit legacy counts or downgrade writer changes", () => {
  upsertDocuments(db, [doc("old")]);
  ageAbsences();
  observe(NOW + 3 * DAY, limited, "all-history");
  expect(db.prepare("SELECT observations FROM document_absences").get()).toEqual({
    observations: 1,
  });
  // This is the UPDATE the older keyed writer can issue without knowing coverage.
  db.prepare(
    "UPDATE document_absences SET observations = observations + 2, last_absent_at = ?",
  ).run(NOW + 4 * DAY);
  expect(db.prepare("SELECT membership_coverage FROM document_absences").get()).toEqual({
    membership_coverage: null,
  });
  expect(sweep(limited).deletedDocumentIds).toEqual([]);
  expect(remaining()).toEqual([{ external_id: "old" }]);
});

test("actual positive presence clears certified omission evidence", () => {
  upsertDocuments(db, [doc("old")]);
  observe(NOW, limited, "all-history");
  const plan = computeSnapshotAbsencePlan(db, PROVIDER, SOURCE, ["old"], POLICY, {
    now: NOW + DAY,
    importPolicy: limited,
  });
  expect(applySnapshotAbsencePlan(db, plan).cleared).toBe(1);
  expect(countPendingAbsences(db)).toBe(0);
});

test("certified absence authority survives a gateway restart and later legacy omission", async () => {
  upsertDocuments(db, [doc("old")]);
  for (let i = 0; i < 3; i++) observe(NOW + i * DAY, limited, "all-history");
  const folder = mkdtempSync(join(tmpdir(), "omnesis-membership-"));
  const file = join(folder, "fixture.db");
  try {
    await db.backup(file);
    db.close();
    db = createDatabase(file);
    observe(NOW + 3 * DAY, limited);
    expect(sweep(limited).deletedDocumentIds).toHaveLength(1);
  } finally {
    db.close();
    rmSync(folder, { recursive: true, force: true });
  }
});

test("independent partition coverage cannot authorize another partition's old omissions", () => {
  upsertDocuments(db, [
    { ...doc("covered"), partitionKey: "covered" },
    { ...doc("filtered"), partitionKey: "filtered" },
  ]);
  for (let i = 0; i < 3; i++) {
    const plan = computeSnapshotAbsencePlan(db, PROVIDER, SOURCE, [], POLICY, {
      now: NOW + i * DAY,
      importPolicy: limited,
      claimedPartitions: ["covered", "filtered"],
      allHistoryPartitions: ["covered"],
    });
    expect(plan.mark.map((x) => x.externalId)).toEqual(["covered"]);
    applySnapshotAbsencePlan(db, plan);
  }
  expect(sweep(limited).deletedDocumentIds).toHaveLength(1);
  expect(remaining()).toEqual([{ external_id: "filtered" }]);
});

test("a stale full-history plan cannot restore a revoked certificate", () => {
  upsertDocuments(db, [doc("old")]);
  observe(NOW, limited, "all-history");
  const stale = computeSnapshotAbsencePlan(db, PROVIDER, SOURCE, [], POLICY, {
    now: NOW + DAY,
    importPolicy: limited,
    membershipCoverage: "all-history",
  });
  const positive = computeSnapshotAbsencePlan(db, PROVIDER, SOURCE, ["old"], POLICY, {
    now: NOW + DAY,
    importPolicy: limited,
  });
  applySnapshotAbsencePlan(db, positive);
  expect(applySnapshotAbsencePlan(db, stale)).toEqual({ marked: 0, cleared: 0 });
  expect(db.prepare("SELECT * FROM document_absences").all()).toEqual([]);
});

test("authority revoked during recertification rolls back both evidence and its certificate", () => {
  upsertDocuments(db, [doc("old")]);
  const revision = new Int32Array(new SharedArrayBuffer(4));
  const plan = computeSnapshotAbsencePlan(db, PROVIDER, SOURCE, [], POLICY, {
    now: NOW,
    importPolicy: { ...limited, authority: { buffer: revision.buffer, revision: 0 } },
    membershipCoverage: "all-history",
  });
  const prepare = db.prepare.bind(db);
  db.prepare = ((sql: string) => {
    const statement = prepare(sql);
    if (sql.startsWith("INSERT INTO document_absences")) {
      const run = statement.run.bind(statement);
      statement.run = ((...args: unknown[]) => {
        const result = run(...args);
        Atomics.store(revision, 0, 1);
        return result;
      }) as typeof statement.run;
    }
    return statement;
  }) as typeof db.prepare;
  expect(applySnapshotAbsencePlan(db, plan)).toEqual({ marked: 0, cleared: 0 });
  expect(db.prepare("SELECT * FROM document_absences").all()).toEqual([]);
});

test("replaying one observation with different coverage cannot add or erase authority", () => {
  upsertDocuments(db, [doc("old")]);
  const observeId = (id: string, now: number, membershipCoverage?: "all-history") =>
    applySnapshotAbsencePlan(
      db,
      computeSnapshotAbsencePlan(db, PROVIDER, SOURCE, [], POLICY, {
        now,
        importPolicy: limited,
        observationId: id,
        membershipCoverage,
      }),
    );
  observeId("legacy-observation", NOW);
  expect(observeId("legacy-observation", NOW + DAY, "all-history")).toEqual({
    marked: 0,
    cleared: 0,
  });
  expect(countPendingAbsences(db)).toBe(0);
  observeId("certified-observation", NOW + DAY, "all-history");
  observeId("certified-observation", NOW + 2 * DAY);
  observeId("certified-observation", NOW + 3 * DAY, "all-history");
  expect(
    db.prepare("SELECT observations,membership_coverage FROM document_absences").get(),
  ).toEqual({ observations: 1, membership_coverage: "all-history" });
});

test("a committed durable page cannot count again after receipt expiry and a long offline gap", () => {
  register({ maxAge: "30d" });
  upsertDocuments(db, [doc("old")]);
  const pageId = "invented-durable-page";
  preparePendingSourcePage(db, {
    sourceId: SOURCE,
    cursorRow: "",
    deviceId: "invented-collector",
    writeEpoch: 0,
    id: pageId,
    payload: {},
  });
  const plan = (now: number) =>
    computeSnapshotAbsencePlan(db, PROVIDER, SOURCE, [], POLICY, {
      now,
      importPolicy: limited,
      observationId: pageId,
      membershipCoverage: "all-history",
    });
  upsertWithCursor(db, {
    providerId: PROVIDER,
    sourceId: SOURCE,
    pendingPageId: pageId,
    documents: [],
    cursor: { page: 2 },
    hasMore: false,
    absencePlan: plan(NOW),
  });
  expect(getPendingSourcePage(db, SOURCE, "")?.cursorCommitted).toBe(true);
  db.prepare("DELETE FROM document_absence_observations").run();
  upsertWithCursor(db, {
    providerId: PROVIDER,
    sourceId: SOURCE,
    pendingPageId: pageId,
    documents: [],
    cursor: { page: 2 },
    hasMore: false,
    absencePlan: plan(NOW + 30 * DAY),
  });
  expect(
    db.prepare("SELECT observations,membership_coverage FROM document_absences").get(),
  ).toEqual({ observations: 1, membership_coverage: "all-history" });
});

test("recent omissions share corroboration across certified and legacy transports", () => {
  upsertDocuments(db, [doc("recent", "2026-05-20T00:00:00Z")]);
  observe(NOW, limited, "all-history");
  observe(NOW + DAY, limited);
  observe(NOW + 2 * DAY, limited, "all-history");
  expect(
    db.prepare("SELECT observations,membership_coverage FROM document_absences").get(),
  ).toEqual({ observations: 3, membership_coverage: null });
  expect(sweep(limited).deletedDocumentIds).toHaveLength(1);
});

test.each([undefined, "all-history"] as const)(
  "entering protected history resets ordinary corroboration (%s)",
  (coverage) => {
    upsertDocuments(db, [doc("aging", "2026-05-20T00:00:00Z")]);
    observe(NOW, limited, "all-history");
    observe(NOW + DAY, limited);
    vi.mocked(Date.now).mockReturnValue(NOW + 30 * DAY);
    observe(NOW + 30 * DAY, limited, coverage);
    expect(
      db.prepare("SELECT observations,membership_coverage FROM document_absences").all(),
    ).toEqual(coverage ? [{ observations: 1, membership_coverage: "all-history" }] : []);
  },
);

test("broader member windows cannot erase a certified clock during collector handoff", () => {
  upsertDocuments(db, [doc("old")]);
  observe(NOW, limited, "all-history");
  observe(NOW + DAY, { config: {} });
  expect(db.prepare("SELECT observations FROM document_absences").get()).toEqual({
    observations: 1,
  });
  observe(NOW + 2 * DAY, { config: {} }, "all-history");
  observe(NOW + 3 * DAY, limited, "all-history");
  expect(
    db.prepare("SELECT observations,membership_coverage FROM document_absences").get(),
  ).toEqual({ observations: 3, membership_coverage: "all-history" });
  expect(sweep(limited).deletedDocumentIds).toHaveLength(1);
});
