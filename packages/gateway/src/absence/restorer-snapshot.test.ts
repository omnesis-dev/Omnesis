// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { beforeEach, afterEach, expect, test, vi } from "vitest";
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
import type { AbsenceImportPolicy } from "./import-window.js";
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
function seed(ids: string[], type = "file", createdAt?: string) {
  upsertDocuments(
    db,
    ids.map((id) => ({
      ...document(id, type),
      ...(createdAt ? { sourceCreatedAt: createdAt } : {}),
    })),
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

test("full-history restorer evidence survives intervening import-filtered snapshots", () => {
  seed(["old"]);
  const limited = { config: { sources: { default: { maxAge: "30d" } } } };
  const omitted = (now: number, full = false) =>
    recordRestorerOmissions(
      db,
      providerId,
      sourceId,
      deviceId,
      planRestorerSnapshot(
        db,
        providerId,
        sourceId,
        deviceId,
        [],
        limited,
        "",
        [],
        [],
        full ? "all-history" : undefined,
      ),
      { minObservations: 3, minAgeMs: 86400000, spacingMs: 28800000 },
      now,
    );
  expect(omitted(100, true)).toEqual([]);
  expect(omissions("old")).toBe(1);
  expect(omitted(86400100)).toEqual([]);
  expect(omissions("old")).toBe(1);
  expect(omitted(86400100, true)).toEqual([]);
  expect(omitted(172800100, true)).toEqual(["old"]);
});

test("an older writer revokes restorer coverage and a new certified observation restarts corroboration", () => {
  seed(["old"]);
  const limited = { config: { sources: { default: { maxAge: "30d" } } } };
  const omitted = (now: number) =>
    recordRestorerOmissions(
      db,
      providerId,
      sourceId,
      deviceId,
      planRestorerSnapshot(
        db,
        providerId,
        sourceId,
        deviceId,
        [],
        limited,
        "",
        [],
        [],
        "all-history",
      ),
      { minObservations: 3, minAgeMs: 86400000, spacingMs: 28800000 },
      now,
    );
  omitted(100);
  omitted(86400100);
  db.prepare(
    "UPDATE replica_deletion_claims SET omissions=omissions+1,last_omitted_at=? WHERE role='restored'",
  ).run(172800100);
  expect(
    db
      .prepare("SELECT membership_coverage FROM replica_deletion_claims WHERE role='restored'")
      .get(),
  ).toEqual({ membership_coverage: null });
  expect(omitted(259200100)).toEqual([]);
  expect(omissions("old")).toBe(1);
});

test("mixed partition certifications do not reset or settle unread restorer partitions", () => {
  seed(["covered", "filtered", "unread"]);
  upsertDocuments(db, [
    ...["covered", "filtered", "unread"].map((id) => ({ ...document(id), partitionKey: id })),
  ]);
  const limited = { config: { sources: { default: { maxAge: "30d" } } } };
  const policy = { minObservations: 3, minAgeMs: 86400000, spacingMs: 28800000 };
  const omitted = (now: number) =>
    recordRestorerOmissions(
      db,
      providerId,
      sourceId,
      deviceId,
      planRestorerSnapshot(
        db,
        providerId,
        sourceId,
        deviceId,
        [],
        limited,
        "",
        [],
        [],
        undefined,
        ["covered"],
        ["covered", "filtered"],
      ),
      policy,
      now,
    );
  expect(omitted(100)).toEqual([]);
  expect(omissions("covered")).toBe(1);
  expect(omissions("filtered")).toBe(0);
  expect(omissions("unread")).toBe(0);
  expect(omitted(86400100)).toEqual([]);
  expect(omitted(172800100)).toEqual(["covered"]);
});

test("restorer recertification rolls back when import authority changes inside its transaction", () => {
  seed(["old"]);
  const revision = new Int32Array(new SharedArrayBuffer(4));
  const plan = planRestorerSnapshot(
    db,
    providerId,
    sourceId,
    deviceId,
    [],
    {
      config: { sources: { default: { maxAge: "30d" } } },
      authority: { buffer: revision.buffer, revision: 0 },
    },
    "",
    [],
    [],
    "all-history",
  );
  const prepare = db.prepare.bind(db);
  db.prepare = ((sql: string) => {
    const statement = prepare(sql);
    if (sql.includes("membership_coverage_nonce = ?")) {
      const run = statement.run.bind(statement);
      statement.run = ((...args: unknown[]) => {
        const result = run(...args);
        Atomics.store(revision, 0, 1);
        return result;
      }) as typeof statement.run;
    }
    return statement;
  }) as typeof db.prepare;
  expect(() => apply(plan)).toThrow("Import window changed");
  expect(omissions("old")).toBe(0);
  expect(
    db
      .prepare("SELECT membership_coverage FROM replica_deletion_claims WHERE role='restored'")
      .get(),
  ).toEqual({ membership_coverage: null });
});

test("a stale certified restorer projection cannot recertify changed documents", () => {
  seed(["old"]);
  const plan = planRestorerSnapshot(
    db,
    providerId,
    sourceId,
    deviceId,
    [],
    { config: { sources: { default: { maxAge: "30d" } } } },
    "",
    [],
    [],
    "all-history",
  );
  upsertDocuments(db, [{ ...document("old"), contentHash: "changed-invented-content" }]);
  expect(apply(plan).deletedDocumentIds).toEqual([]);
  expect(omissions("old")).toBe(0);
  expect(
    db
      .prepare("SELECT membership_coverage FROM replica_deletion_claims WHERE role='restored'")
      .get(),
  ).toEqual({ membership_coverage: null });
});

test("restorer observation receipts survive coverage changes and prevent replay corroboration", () => {
  seed(["old"]);
  const limited = { config: { sources: { default: { maxAge: "30d" } } } };
  const observe = (id: string, now: number, coverage?: "all-history") =>
    recordRestorerOmissions(
      db,
      providerId,
      sourceId,
      deviceId,
      {
        ...planRestorerSnapshot(
          db,
          providerId,
          sourceId,
          deviceId,
          [],
          limited,
          "",
          [],
          [],
          coverage,
        ),
        observationId: id,
      },
      { minObservations: 3, minAgeMs: 86400000, spacingMs: 28800000 },
      now,
    );
  observe("legacy-observation", 100);
  observe("legacy-observation", 86400100, "all-history");
  expect(omissions("old")).toBe(0);
  observe("certified-observation", 86400100, "all-history");
  observe("certified-observation", 172800100, "all-history");
  observe("certified-observation", 259200100);
  expect(omissions("old")).toBe(1);
  expect(db.prepare("SELECT COUNT(*) AS n FROM replica_snapshot_observations").get()).toEqual({
    n: 2,
  });
});

test.each([false, true])(
  "actual old-item presence clears certified restorer evidence (arriving=%s)",
  (arriving) => {
    seed(["old"]);
    const limited = { config: { sources: { default: { maxAge: "30d" } } } };
    const policy = { minObservations: 3, minAgeMs: 86400000, spacingMs: 28800000 };
    const first = planRestorerSnapshot(
      db,
      providerId,
      sourceId,
      deviceId,
      [],
      limited,
      "",
      [],
      [],
      "all-history",
    );
    recordRestorerOmissions(db, providerId, sourceId, deviceId, first, policy, 100);
    expect(omissions("old")).toBe(1);
    const positive = planRestorerSnapshot(
      db,
      providerId,
      sourceId,
      deviceId,
      arriving ? [] : ["old"],
      limited,
      "",
      [],
      arriving ? ["old"] : [],
    );
    expect(positive.importProtected).toEqual([]);
    recordRestorerOmissions(db, providerId, sourceId, deviceId, positive, policy, 86400100);
    expect(omissions("old")).toBe(0);
    expect(
      db
        .prepare("SELECT membership_coverage FROM replica_deletion_claims WHERE role='restored'")
        .get(),
    ).toEqual({ membership_coverage: null });
  },
);

test("a superseded certified observation cannot replan against newer positive evidence", () => {
  seed(["old"]);
  const limited = { config: { sources: { default: { maxAge: "30d" } } } };
  const prepare = () => ({
    ...planRestorerSnapshot(
      db,
      providerId,
      sourceId,
      deviceId,
      [],
      limited,
      "",
      [],
      [],
      "all-history",
    ),
    observationId: "superseded-observation",
  });
  const stale = prepare();
  upsertDocuments(db, [{ ...document("old"), contentHash: "newer-invented-content" }]);
  const policy = { minObservations: 3, minAgeMs: 86400000, spacingMs: 28800000 };
  expect(recordRestorerOmissions(db, providerId, sourceId, deviceId, stale, policy, 100)).toEqual(
    [],
  );
  expect(
    recordRestorerOmissions(db, providerId, sourceId, deviceId, prepare(), policy, 86400100),
  ).toEqual([]);
  expect(omissions("old")).toBe(0);
});

test("recent restorer omissions corroborate across alternating coverage transports", () => {
  seed(["recent"], "file", new Date().toISOString());
  const limited = { config: { sources: { default: { maxAge: "30d" } } } };
  const omit = (now: number, coverage?: "all-history") =>
    recordRestorerOmissions(
      db,
      providerId,
      sourceId,
      deviceId,
      planRestorerSnapshot(db, providerId, sourceId, deviceId, [], limited, "", [], [], coverage),
      { minObservations: 3, minAgeMs: 86400000, spacingMs: 28800000 },
      now,
    );
  expect(omit(100, "all-history")).toEqual([]);
  expect(omit(86400100)).toEqual([]);
  expect(omit(172800100, "all-history")).toEqual(["recent"]);
});

test.each([undefined, "all-history"] as const)(
  "aging restorer history cannot inherit ordinary corroboration (%s)",
  (coverage) => {
    const now = Date.parse("2026-06-01T00:00:00Z");
    const day = 86400000;
    const clock = vi.spyOn(Date, "now").mockReturnValue(now);
    try {
      seed(["aging"], "file", "2026-05-20T00:00:00Z");
      const limited = { config: { sources: { default: { maxAge: "30d" } } } };
      const omit = (at: number, flag?: "all-history") =>
        recordRestorerOmissions(
          db,
          providerId,
          sourceId,
          deviceId,
          planRestorerSnapshot(db, providerId, sourceId, deviceId, [], limited, "", [], [], flag),
          { minObservations: 3, minAgeMs: day, spacingMs: day / 3 },
          at,
        );
      omit(now, "all-history");
      omit(now + day);
      expect(omissions("aging")).toBe(2);
      clock.mockReturnValue(now + 30 * day);
      expect(omit(now + 30 * day, coverage)).toEqual([]);
      expect(omissions("aging")).toBe(coverage ? 1 : 0);
    } finally {
      clock.mockRestore();
    }
  },
);

test("restorer certificates survive broader member windows without inheriting legacy counts", () => {
  seed(["old"]);
  const limited = { config: { sources: { default: { maxAge: "30d" } } } };
  const omit = (now: number, config: AbsenceImportPolicy, coverage?: "all-history") =>
    recordRestorerOmissions(
      db,
      providerId,
      sourceId,
      deviceId,
      planRestorerSnapshot(db, providerId, sourceId, deviceId, [], config, "", [], [], coverage),
      { minObservations: 3, minAgeMs: 86400000, spacingMs: 28800000 },
      now,
    );
  omit(100, limited, "all-history");
  omit(86400100, { config: {} });
  expect(omissions("old")).toBe(1);
  expect(omit(172800100, { config: {} }, "all-history")).toEqual([]);
  expect(omit(259200100, limited, "all-history")).toEqual(["old"]);
});
