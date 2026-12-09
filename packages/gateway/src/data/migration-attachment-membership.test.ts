// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { expect, test } from "vitest";
import { createDatabase, upsertDocuments } from "../db.js";
import {
  ATTACHMENT_PARENT_INDEX,
  preserveAttachmentMembership,
} from "./migration-attachment-membership.js";
import {
  computeSnapshotAbsencePlan,
  applySnapshotAbsencePlan,
  listDueAbsences,
} from "./repositories/AbsenceRepository.js";

test("upgrading clears old attachment deletion evidence, retains documents and indexes parent reads", () => {
  const db = createDatabase(":memory:");
  try {
    upsertDocuments(
      db,
      ["message", "message/att/scan"].map((externalId) => ({
        providerId: "fixture",
        sourceId: "fixture:mail",
        externalId,
        title: "Fictional agenda",
        content: "Complete scanned details",
        contentHash: externalId,
        metadata:
          externalId === "message"
            ? { documentType: "email" }
            : {
                documentType: "attachment",
                extra: { parentExternalId: "message" },
              },
        sourceCreatedAt: "2020-01-01T00:00:00Z",
        sourceUpdatedAt: "2020-01-01T00:00:00Z",
      })) as any,
    );
    const policy = { minObservations: 1, minAgeMs: 0, maxMarksPerSnapshot: 100 };
    applySnapshotAbsencePlan(
      db,
      computeSnapshotAbsencePlan(db, "fixture", "fixture:mail", [], policy, { now: 1000 }),
    );
    expect(listDueAbsences(db, { dueBefore: 1001, minObservations: 1, limit: 100 })).toHaveLength(
      2,
    );
    db.exec(`DROP INDEX IF EXISTS ${ATTACHMENT_PARENT_INDEX}`);
    preserveAttachmentMembership(db);
    preserveAttachmentMembership(db);
    expect(db.prepare("SELECT count(*) FROM documents").pluck().get()).toBe(2);
    expect(db.prepare("SELECT external_id FROM document_absences").pluck().all()).toEqual([
      "message",
    ]);
    const plan = db
      .prepare(
        `EXPLAIN QUERY PLAN SELECT json_extract(metadata, '$.extra.parentExternalId')
      FROM documents INDEXED BY ${ATTACHMENT_PARENT_INDEX}
      WHERE id = ? AND json_extract(metadata, '$.documentType') = 'attachment'`,
      )
      .all("unused") as Array<{ detail: string }>;
    expect(plan.map((r) => r.detail).join("\n")).toContain(ATTACHMENT_PARENT_INDEX);
  } finally {
    db.close();
  }
});
