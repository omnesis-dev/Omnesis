// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { beforeEach, afterEach, expect, test } from "vitest";
import { createDatabase, upsertDocuments } from "../db.js";
import {
  applyReplicaOmissions,
  upsertWithCursor,
  upsertWithCursorYieldable,
} from "../data/repositories/DocumentRepository.js";
import {
  recordDeletionClaims,
  recordPresenceClaims,
  recordRestorerOmissions,
  clearClaimsForDevice,
} from "../data/repositories/ReplicaDeletionClaimRepository.js";
import { computeSnapshotAbsencePlan } from "../data/repositories/AbsenceRepository.js";
import { planRestorerSnapshot } from "./restorer-snapshot.js";
import type { DocumentInput } from "@omnesis/types";

const providerId = "invented",
  sourceId = "invented:local",
  deviceId = "member-b";
const policy = { minObservations: 3, minAgeMs: 86400000, maxMarksPerSnapshot: 200 };
let db: ReturnType<typeof createDatabase>;
function document(externalId: string, type = "file"): DocumentInput {
  return {
    providerId,
    sourceId,
    externalId,
    title: externalId,
    content: "invented text",
    contentHash: externalId,
    sourceCreatedAt: "2020-01-01T00:00:00Z",
    sourceUpdatedAt: "2026-01-01T00:00:00Z",
    metadata: { documentType: type },
  } as DocumentInput;
}
function seed(ids: string[], type = "file") {
  upsertDocuments(
    db,
    ids.map((id) => document(id, type)),
  );
  recordDeletionClaims(db, providerId, sourceId, "member-a", ids, 1);
  recordPresenceClaims(db, providerId, sourceId, deviceId, ids, 2);
}
function omissions(id: string) {
  return db
    .prepare<[string], { omissions: number }>(
      "SELECT omissions FROM replica_deletion_claims WHERE device_id='member-b' AND external_id=?",
    )
    .get(id)?.omissions;
}
function apply(restorerSnapshot: ReturnType<typeof planRestorerSnapshot>) {
  return applyReplicaOmissions(db, {
    providerId,
    sourceId,
    deviceId,
    restorerSnapshot,
    absencePolicy: policy,
    cursorRow: "",
    streamId: "",
  });
}
beforeEach(() => {
  db = createDatabase(":memory:");
});
afterEach(() => db.close());

test("reader projection distinguishes import-protected history from contacts", () => {
  seed(["old"]);
  seed(["contact"], "contact");
  const plan = planRestorerSnapshot(db, providerId, sourceId, deviceId, [], {
    config: { sources: { default: { maxAge: "30d" } } },
  });
  expect(plan.named).toEqual(["old"]);
  expect(plan.omitted).toEqual(["contact"]);
  apply(plan);
  expect(omissions("old")).toBe(0);
  expect(omissions("contact")).toBe(1);
});

test("a document type change between reader and writer revokes stale import eligibility", () => {
  seed(["changed"], "contact");
  const plan = planRestorerSnapshot(db, providerId, sourceId, deviceId, [], {
    config: { sources: { default: { maxAge: "30d" } } },
  });
  expect(plan.omitted).toEqual(["changed"]);
  upsertDocuments(db, [document("changed", "file")]);
  apply(plan);
  expect(omissions("changed")).toBe(0);
});

test("current page arrivals are positive evidence and rebase the reader scope for sibling omissions", () => {
  seed(["arriving", "absent"]);
  const plan = planRestorerSnapshot(
    db,
    providerId,
    sourceId,
    deviceId,
    [],
    { config: {} },
    "",
    [],
    ["arriving"],
  );
  upsertWithCursor(db, {
    providerId,
    sourceId,
    documents: [document("arriving")],
    replicaClaimDeviceId: deviceId,
    restorerSnapshot: plan,
    absencePolicy: policy,
    cursor: { page: 2 },
    hasMore: false,
  });
  expect(omissions("arriving")).toBe(0);
  expect(omissions("absent")).toBe(1);
});

test("a stale prepared cursor page cannot bless its projection by writing another document", () => {
  seed(["changed"], "contact");
  const plan = planRestorerSnapshot(db, providerId, sourceId, deviceId, [], {
    config: { sources: { default: { maxAge: "30d" } } },
  });
  upsertDocuments(db, [document("changed", "file")]);
  upsertWithCursor(db, {
    providerId,
    sourceId,
    documents: [document("other")],
    replicaClaimDeviceId: deviceId,
    restorerSnapshot: plan,
    absencePolicy: policy,
    cursor: { page: 2 },
    hasMore: false,
  });
  expect(omissions("changed")).toBe(0);
});

test("ledger-only role transitions revoke projections without a document arrival", () => {
  seed(["changed"]);
  const plan = planRestorerSnapshot(db, providerId, sourceId, deviceId, [], { config: {} });
  recordDeletionClaims(db, providerId, sourceId, deviceId, ["changed"], 3);
  expect(
    planRestorerSnapshot(db, providerId, sourceId, deviceId, [], { config: {} }).scope,
  ).not.toEqual(plan.scope);
  expect(apply(plan).deletedDocumentIds).toEqual([]);
  expect(omissions("changed")).toBe(0);
});

test("the writer applies a prepared projection without reading individual documents", () => {
  seed(["old"], "contact");
  const plan = planRestorerSnapshot(db, providerId, sourceId, deviceId, [], {
    config: { sources: { default: { maxAge: "30d" } } },
  });
  const prepare = db.prepare.bind(db);
  db.prepare = ((sql: string) => {
    expect(sql).not.toMatch(/\bdocuments\b/);
    return prepare(sql);
  }) as typeof db.prepare;
  recordRestorerOmissions(
    db,
    providerId,
    sourceId,
    deviceId,
    plan,
    { minObservations: 3, minAgeMs: 86400000, spacingMs: 86400000 },
    Date.now(),
  );
  expect(omissions("old")).toBe(1);
});

test("cooperative page chunks preserve and rebase restorer projection authority", () => {
  seed(["arriving", "absent"]);
  const plan = planRestorerSnapshot(
    db,
    providerId,
    sourceId,
    deviceId,
    [],
    { config: {} },
    "",
    [],
    ["arriving"],
  );
  const token = { requested: () => true };
  let result = upsertWithCursorYieldable(
    db,
    {
      providerId,
      sourceId,
      documents: [document("arriving"), document("other"), document("last")],
      replicaClaimDeviceId: deviceId,
      restorerSnapshot: plan,
      absencePolicy: policy,
      cursor: { page: 2 },
      hasMore: false,
    },
    { token, chunkSize: 1 },
  );
  let guard = 0;
  while (result.kind === "yield") {
    if (++guard > 10) throw new Error("page did not finish");
    result = upsertWithCursorYieldable(db, result.resume, { token, chunkSize: 1 });
  }
  expect(result.kind).toBe("done");
  expect(omissions("arriving")).toBe(0);
  expect(omissions("absent")).toBe(1);
});

test("an interleaved metadata update revokes a yielded page projection", () => {
  seed(["changed"], "contact");
  const plan = planRestorerSnapshot(db, providerId, sourceId, deviceId, [], {
    config: { sources: { default: { maxAge: "30d" } } },
  });
  const token = { requested: () => true };
  let result = upsertWithCursorYieldable(
    db,
    {
      providerId,
      sourceId,
      documents: [document("one"), document("two"), document("three")],
      replicaClaimDeviceId: deviceId,
      restorerSnapshot: plan,
      absencePolicy: policy,
      cursor: { page: 2 },
      hasMore: false,
    },
    { token, chunkSize: 1 },
  );
  expect(result.kind).toBe("yield");
  upsertDocuments(db, [document("changed", "file")]);
  let guard = 0;
  while (result.kind === "yield") {
    if (++guard > 10) throw new Error("page did not finish");
    result = upsertWithCursorYieldable(db, result.resume, { token, chunkSize: 1 });
  }
  expect(omissions("changed")).toBe(0);
});

test.each(["role cycle", "remove and reinsert"])(
  "a same-millisecond %s cannot lend old evidence to a new restore",
  (kind) => {
    seed(["changed"]);
    const plan = planRestorerSnapshot(db, providerId, sourceId, deviceId, [], { config: {} });
    if (kind === "role cycle")
      recordDeletionClaims(db, providerId, sourceId, deviceId, ["changed"], 2);
    else clearClaimsForDevice(db, sourceId, deviceId);
    recordPresenceClaims(db, providerId, sourceId, deviceId, ["changed"], 2);
    apply(plan);
    expect(omissions("changed")).toBe(0);
  },
);

test("a page's own tombstone transitions preserve its fresh sibling omission and absence plan", () => {
  seed(["absent", "gone"]);
  const restorerSnapshot = planRestorerSnapshot(
    db,
    providerId,
    sourceId,
    deviceId,
    [],
    { config: {} },
    "",
    ["gone"],
  );
  const absencePlan = computeSnapshotAbsencePlan(db, providerId, sourceId, [], policy);
  upsertWithCursor(db, {
    providerId,
    sourceId,
    deletedExternalIds: ["gone"],
    replicaClaimDeviceId: deviceId,
    restorerSnapshot,
    absencePlan,
    absencePolicy: policy,
    cursor: { page: 2 },
    hasMore: false,
  });
  expect(omissions("absent")).toBe(1);
  expect(db.prepare("SELECT external_id FROM documents ORDER BY external_id").all()).toEqual([
    { external_id: "absent" },
  ]);
  expect(db.prepare("SELECT external_id FROM document_absences").all()).toEqual([
    { external_id: "absent" },
  ]);
});
