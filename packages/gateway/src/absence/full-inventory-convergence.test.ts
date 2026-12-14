// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath
import { afterEach, expect, test, vi } from "vitest";
import { OneDriveSource } from "@omnesis/provider-outlook/src/onedrive.js";
import { DeltaExpiredError } from "@omnesis/provider-outlook/src/graph-client.js";
import { resolveAttachmentConfig } from "@omnesis/core";
import { createDatabase, upsertDocuments, deleteWholeDocumentsByIds } from "../db.js";
import {
  computeSnapshotAbsencePlan,
  applySnapshotAbsencePlan,
  listDueAbsences,
  sweepDueAbsences,
  countPendingAbsences,
} from "../data/repositories/AbsenceRepository.js";
import type { OneDriveCursor } from "@omnesis/provider-outlook/src/onedrive-types.js";

const DAY = 86400000,
  NOW = Date.parse("2026-06-01T00:00:00Z");
const item = {
  id: "retained-file",
  name: "fictional.txt",
  webUrl: "https://example.com/fictional",
  size: 12,
  eTag: "tag-v1",
  createdDateTime: "2020-01-01T00:00:00Z",
  lastModifiedDateTime: "2020-01-02T00:00:00Z",
  file: { mimeType: "text/plain" },
  parentReference: { driveId: "invented-drive", path: "/drive/root:/Documents" },
};
const dbs: ReturnType<typeof createDatabase>[] = [];
afterEach(() => {
  for (const db of dbs.splice(0)) db.close();
  vi.restoreAllMocks();
});
test.each([false, true].flatMap((legacy) => [false, true].map((limited) => ({ legacy, limited }))))(
  "complete expired-delta inventory deletes missing old file (legacy=$legacy, limited=$limited)",
  async ({ legacy, limited }) => {
    const clock = vi.spyOn(Date, "now").mockReturnValue(NOW);
    const graph = {
      get: vi.fn(),
      getBytes: vi.fn(async () => new TextEncoder().encode("invented body")),
    };
    const source = (cutoff?: string) => {
      const x = new OneDriveSource(
        async () => "invented-token",
        "onedrive:fixture@example.com",
        "microsoft:fixture@example.com",
        cutoff,
        { attachmentConfig: resolveAttachmentConfig({}, { defaultEnabled: true }) },
      );
      Object.defineProperty(x, "graph", { value: graph });
      return x;
    };
    graph.get.mockResolvedValueOnce({ value: [item], "@odata.deltaLink": "original-delta" });
    const seeded = await source().sync(null);
    expect(seeded.documents).toHaveLength(1);
    const db = createDatabase(":memory:");
    dbs.push(db);
    upsertDocuments(db, seeded.documents);
    let cursor: OneDriveCursor = legacy
      ? { phase: "incremental", link: "expired", seen: {} }
      : seeded.cursor;
    const policy = { minObservations: 3, minAgeMs: DAY, maxMarksPerSnapshot: 10000 };
    const importPolicy = { config: limited ? { sources: { default: { maxAge: "30d" } } } : {} };
    const document = seeded.documents[0];
    const marks: number[] = [];
    for (let i = 0; i < 4; i++) {
      clock.mockReturnValue(NOW + i * DAY);
      graph.get.mockImplementation(async (url: string) => {
        if (url.includes("/me/drive/root/delta"))
          return { value: [], "@odata.deltaLink": `empty-delta-${i}` };
        throw new DeltaExpiredError();
      });
      const page = await source("2026-05-02T00:00:00Z").sync(cursor);
      cursor = page.cursor;
      expect(page.membershipCoverage).toBe("all-history");
      expect(page.presentExternalIds).toEqual([]);
      expect(page.deletedExternalIds).toEqual([]);
      const plan = computeSnapshotAbsencePlan(
        db,
        document.providerId,
        document.sourceId,
        page.presentExternalIds!,
        policy,
        { now: NOW + i * DAY, importPolicy, membershipCoverage: page.membershipCoverage },
      );
      marks.push(plan.mark.length);
      applySnapshotAbsencePlan(db, plan);
    }
    const due = listDueAbsences(db, {
      dueBefore: NOW + 3 * DAY - DAY,
      minObservations: 3,
      limit: 200,
      importPolicy,
    });
    const swept = sweepDueAbsences(
      db,
      due.map((x) => x.documentId),
      {
        minObservations: 3,
        dueBefore: NOW + 2 * DAY,
        now: NOW + 3 * DAY,
        importWindows: due.flatMap((x) => (x.importWindow ? [x.importWindow] : [])),
        deleteDocumentsByIds: deleteWholeDocumentsByIds,
      },
    );
    expect({
      marks,
      pending: countPendingAbsences(db),
      deleted: swept.deletedDocumentIds.length,
      remaining: db.prepare("SELECT external_id FROM documents").all(),
    }).toMatchObject({ deleted: 1, remaining: [] });
  },
);
