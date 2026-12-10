// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Database from "better-sqlite3";
import { expect, test, vi } from "vitest";
import { sourceParamsFingerprint } from "@omnesis/core";
import { ProviderId, SourceId, type DocumentInput } from "@omnesis/types";
import {
  createDatabase,
  upsertDocuments,
  deleteDocumentsByIds,
  tombstoneDocuments,
} from "@omnesis/gateway/src/db.js";
import { DOCUMENT_VERSION_READS } from "@omnesis/gateway/src/data/document-version-reads.js";
import {
  computeSnapshotAbsencePlan,
  applySnapshotAbsencePlan,
  listDueAbsences,
  sweepDueAbsences,
} from "@omnesis/gateway/src/data/repositories/AbsenceRepository.js";
import { beginSyncAttempt } from "@omnesis/gateway/src/data/repositories/SyncStateRepository.js";
import {
  createGmailSource,
  createMockGmail,
  makeGmailMessage,
  createDriveSource,
  createMockDrive,
} from "@omnesis/provider-google/src/testing/mock-google.js";
import {
  appendMembershipInventory,
  createMembershipInventoryTables,
  membershipInventoryContext,
  type InventoryScope,
} from "@omnesis/gateway/src/data/repositories/MembershipInventoryRepository.js";
import type { SyncCursor } from "@omnesis/source-sdk";

test.each([false, true])(
  "real Drive pagination detects a 17-token loop without capping a legitimate walk (loop=$0)",
  async (loop) => {
    const sourceId = "google-drive:cycle@example.com";
    const providerId = "google:cycle@example.com";
    const db = new Database(":memory:");
    try {
      createMembershipInventoryTables(db);
      db.exec(`CREATE TABLE sources(id TEXT PRIMARY KEY,config TEXT,multi_device_mode TEXT,device_id TEXT);
      CREATE TABLE source_devices(source_id TEXT,device_id TEXT,config_override TEXT);
      CREATE TABLE source_wipe_epoch(source_id TEXT,device_id TEXT,epoch INTEGER);
      CREATE TABLE pending_source_pages(source_id TEXT,payload_json TEXT);`);
      db.prepare("INSERT INTO sources VALUES(?,NULL,'exclusive','device')").run(sourceId);
      db.prepare("INSERT INTO source_wipe_epoch VALUES(?,'',1)").run(sourceId);
      const scope: InventoryScope = {
        sourceId,
        providerId,
        deviceId: "device",
        writeEpoch: 1,
        policy: "unlimited",
        paramsFingerprint: sourceParamsFingerprint({}),
      };
      const drive = createMockDrive();
      drive.changes.getStartPageToken.mockResolvedValue({
        data: { startPageToken: "metadata-anchor" },
      });
      drive.changes.list.mockImplementation(async ({ pageToken }: { pageToken: string }) => ({
        data: {
          changes: [],
          newStartPageToken: pageToken === "content-live" ? "content-live" : "metadata-finished",
        },
      }));
      drive.files.list.mockImplementation(async ({ pageToken }: { pageToken?: string }) => {
        const index = pageToken ? Number(pageToken.slice(5)) : 0;
        return {
          data: {
            incompleteSearch: false,
            files: [{ id: `raw-${index}` }],
            nextPageToken: index < 16 ? `page-${index + 1}` : loop ? "page-0" : undefined,
          },
        };
      });
      let cursor: SyncCursor = { phase: "incremental", startPageToken: "content-live" };
      let detected = false;
      let sealed = false;
      for (let tick = 0; tick < 22; tick++) {
        const context = membershipInventoryContext(db, scope);
        const result = await createDriveSource(drive, { accountId: "cycle@example.com" }).sync(
          cursor,
          { membershipInventory: context },
        );
        expect(result.documents).toEqual([]);
        expect(result.deletedExternalIds).toEqual([]);
        expect(result.inventoryPage).toBeDefined();
        const accepted = db.transaction(() =>
          appendMembershipInventory(db, scope, {
            ...result.inventoryPage!,
            paramsFingerprint: scope.paramsFingerprint,
          }),
        )();
        if (!accepted) {
          detected = true;
          break;
        }
        cursor = JSON.parse(JSON.stringify(result.cursor)) as SyncCursor;
        if (result.inventoryPage?.seal) {
          sealed = true;
          break;
        }
      }
      expect({ detected, sealed }).toEqual(
        loop ? { detected: true, sealed: false } : { detected: false, sealed: true },
      );
      expect(drive.files.export).not.toHaveBeenCalled();
    } finally {
      db.close();
    }
  },
);

test.each(["namespaced", "raw-404", "raw-trashed", "suppressed-raw"] as const)(
  "an aged %s draft preserves its identities and only confirms proven membership",
  async (mode) => {
    const db = createDatabase(":memory:");
    const day = 86_400_000;
    let clock = Date.UTC(2026, 5, 10);
    const now = vi.spyOn(Date, "now").mockImplementation(() => clock);
    const sourceId = "gmail:retention@example.com",
      providerId = "google:retention@example.com";
    const draftId = "retained-container",
      rawId = "retained-raw",
      canonicalId = mode === "namespaced" ? `gmail-draft:${draftId}` : "retained-original-raw";
    try {
      db.prepare(
        "INSERT INTO devices(id,name,kind,paired_at) VALUES('collector','Fictional collector','collector',1)",
      ).run();
      db.prepare(
        "INSERT INTO sources(id,type,account_id,device_id,multi_device_mode,created_at,updated_at) VALUES(?,'gmail','retention@example.com','collector','exclusive',1,1)",
      ).run(sourceId);
      const gmail = createMockGmail();
      gmail.users.getProfile.mockResolvedValue({ data: { messagesTotal: 0, historyId: "200" } });
      gmail.users.history.list.mockResolvedValue({ data: { history: [], historyId: "200" } });
      gmail.users.messages.list.mockResolvedValue({ data: { messages: [] } });
      gmail.users.drafts.list.mockResolvedValue({
        data: { drafts: [{ id: draftId, message: { id: rawId } }] },
      });
      gmail.users.drafts.get.mockResolvedValue({
        data: {
          id: draftId,
          message: makeGmailMessage(rawId, {
            internalDate: String(Date.parse("2020-01-01T00:00:00Z")),
            date: "Wed, 01 Jan 2020 00:00:00 GMT",
            subject: "Fictional retained outline",
            from: "maya@example.com",
            to: "jamie@example.org",
            labelIds: ["DRAFT"],
          }),
        },
      });
      const versions = async (expected: readonly { externalId: string; contentHash: string }[]) =>
        DOCUMENT_VERSION_READS.documentVersions(
          db,
          providerId,
          sourceId,
          expected.map((item) => item.externalId),
          [...expected],
          "",
        ).matchingIds;
      const options = {
        accountId: "retention@example.com",
        indexDrafts: true,
        now: () => clock,
        checkExistingExternalIds: async (ids: readonly string[]) =>
          ids.filter(
            (id) =>
              !!db
                .prepare(
                  "SELECT 1 FROM documents WHERE provider_id=? AND source_id=? AND external_id=?",
                )
                .get(providerId, sourceId, id),
          ),
        checkExistingDocumentVersions: versions,
      };
      let membershipStarted = false;
      if (mode !== "namespaced") {
        gmail.users.messages.get.mockImplementation(async ({ id }: { id: string }) => {
          if (mode === "raw-trashed" && membershipStarted && id === canonicalId)
            return { data: { id, labelIds: ["TRASH"] } };
          throw Object.assign(new Error("Fictional prior draft revision is gone"), { code: 404 });
        });
      }
      // Obtain the actual stable-anchor hash/date cache through an ordinary content read.
      const materialized = await createGmailSource(gmail, {
        ...options,
        importPolicy: { maxAge: null },
      }).sync({
        phase: "incremental",
        historyId: "100",
        draftExternalIds: { [draftId]: canonicalId },
      });
      const canonical = materialized.documents.find((doc) => doc.externalId === canonicalId);
      expect(canonical).toBeDefined();
      upsertDocuments(db, materialized.documents);
      const extra = (externalId: string): DocumentInput => ({
        providerId: ProviderId(providerId),
        sourceId: SourceId(sourceId),
        externalId,
        title: "Fictional old mail",
        content: "Fictional retained content",
        contentHash: externalId,
        metadata: { documentType: "email" },
        sourceCreatedAt: "2020-01-01T00:00:00Z",
        sourceUpdatedAt: "2020-01-01T00:00:00Z",
      });
      upsertDocuments(db, [extra(rawId), extra("unrelated-deleted-mail")]);
      if (mode === "suppressed-raw") {
        const row = db.prepare("SELECT id FROM documents WHERE external_id=?").get(canonicalId) as {
          id: string;
        };
        tombstoneDocuments(db, providerId, sourceId, [canonicalId]);
        deleteDocumentsByIds(db, [row.id]);
      }
      const retained = db
        .prepare(
          "SELECT id,external_id,content_hash FROM documents WHERE external_id IN (?,?) ORDER BY external_id",
        )
        .all(rawId, canonicalId);
      expect(
        await versions([{ externalId: canonicalId, contentHash: canonical!.contentHash! }]),
      ).toEqual(mode === "suppressed-raw" ? [] : [canonicalId]);
      membershipStarted = true;
      if (mode !== "namespaced") {
        gmail.users.history.list.mockImplementation(
          async ({ startHistoryId }: { startHistoryId: string }) => ({
            data: {
              historyId: "201",
              history:
                startHistoryId === "200"
                  ? [{ messagesDeleted: [{ message: { id: canonicalId } }] }]
                  : [],
            },
          }),
        );
      }
      const fullReads = gmail.users.drafts.get.mock.calls.filter(
        ([params]: [{ format?: string }]) => params.format === "full",
      ).length;
      expect(fullReads).toBe(1);
      const importPolicy = { config: { sources: { default: { maxAge: "1d" } } } };
      const epoch = beginSyncAttempt(db, sourceId);
      const scope: InventoryScope = {
        sourceId,
        providerId,
        deviceId: "collector",
        writeEpoch: epoch,
        policy: "1d",
        importPolicy,
        paramsFingerprint: sourceParamsFingerprint({}, "1d"),
      };
      const policy = { minObservations: 3, minAgeMs: 300, maxMarksPerSnapshot: 500 };
      const source = createGmailSource(gmail, {
        ...options,
        importPolicy: { maxAge: "1d" },
        dataCutoff: new Date(clock - day).toISOString(),
      });
      let cursor = materialized.cursor;
      let seals = 0;
      for (let observation = 0; observation < 3; observation++) {
        clock += day + 1;
        for (let tick = 0; tick < 8; tick++) {
          const context = membershipInventoryContext(db, scope);
          const result = await source.sync(cursor, { membershipInventory: context });
          expect(result.documents).toEqual([]);
          expect(result.deletedExternalIds).toEqual([]);
          cursor = JSON.parse(JSON.stringify(result.cursor)) as SyncCursor;
          if (!result.inventoryPage) continue;
          const page = { ...result.inventoryPage, paramsFingerprint: scope.paramsFingerprint };
          const accepted = db.transaction(() => appendMembershipInventory(db, scope, page))();
          expect(accepted).not.toBeNull();
          if (!page.seal) continue;
          seals++;
          const plan = computeSnapshotAbsencePlan(db, providerId, sourceId, [], policy, {
            inventory: { id: page.id, generation: accepted!.generation },
            observationId: page.id,
            membershipCoverage: "all-history",
            importPolicy,
            now: clock,
          });
          applySnapshotAbsencePlan(db, plan, epoch);
          break;
        }
      }
      expect(seals).toBe(mode === "suppressed-raw" ? 0 : 3);
      clock += 301;
      const due = listDueAbsences(db, {
        dueBefore: clock - 300,
        minObservations: 3,
        limit: 20,
        importPolicy,
      });
      sweepDueAbsences(
        db,
        due.map((row) => row.documentId),
        { minObservations: 3, dueBefore: clock - 300, now: clock, deleteDocumentsByIds },
      );
      const unrelated = db
        .prepare("SELECT 1 FROM documents WHERE external_id='unrelated-deleted-mail'")
        .get();
      if (mode === "suppressed-raw") expect(unrelated).toBeDefined();
      else expect(unrelated).toBeUndefined();
      expect(
        db
          .prepare(
            "SELECT id,external_id,content_hash FROM documents WHERE external_id IN (?,?) ORDER BY external_id",
          )
          .all(rawId, canonicalId),
      ).toEqual(retained);
      expect(
        gmail.users.drafts.get.mock.calls.filter(
          ([params]: [{ format?: string }]) => params.format === "full",
        ),
      ).toHaveLength(fullReads);
      if (mode === "namespaced") expect(gmail.users.messages.get).not.toHaveBeenCalled();
      else {
        expect(
          (cursor as { draftExternalIds?: Record<string, string> }).draftExternalIds?.[draftId],
        ).toBe(canonicalId);
        expect(
          db.prepare("SELECT 1 FROM documents WHERE external_id=?").get(`gmail-draft:${draftId}`),
        ).toBeUndefined();
        expect(
          gmail.users.messages.get.mock.calls.every(
            ([params]: [{ format?: string }]) => params.format === "minimal",
          ),
        ).toBe(true);
      }
    } finally {
      now.mockRestore();
      db.close();
    }
  },
);

test("bare legacy unadmitted edited drafts withhold absence while ordinary mail advances", async () => {
  const db = createDatabase(":memory:");
  const day = 86_400_000;
  let clock = Date.UTC(2026, 5, 10);
  const now = vi.spyOn(Date, "now").mockImplementation(() => clock);
  const sourceId = "gmail:bare@example.com",
    providerId = "google:bare@example.com";
  const oldId = "retained-older-raw",
    editedId = "edited-current-raw",
    freshId = "ordinary-new-mail";
  try {
    db.prepare(
      "INSERT INTO devices(id,name,kind,paired_at) VALUES('collector','Fictional collector','collector',1)",
    ).run();
    db.prepare(
      "INSERT INTO sources(id,type,account_id,device_id,multi_device_mode,created_at,updated_at) VALUES(?,'gmail','bare@example.com','collector','exclusive',1,1)",
    ).run(sourceId);
    upsertDocuments(
      db,
      [oldId, "unrelated-old-mail"].map((externalId): DocumentInput => ({
        providerId: ProviderId(providerId),
        sourceId: SourceId(sourceId),
        externalId,
        title: "Fictional retained history",
        content: "An existing fictional draft revision.",
        contentHash: externalId,
        metadata: { documentType: "email", extra: { isDraft: externalId === oldId } },
        sourceCreatedAt: "2020-01-01T00:00:00Z",
        sourceUpdatedAt: "2020-01-01T00:00:00Z",
      })),
    );
    const retained = db
      .prepare("SELECT id,content,content_hash FROM documents WHERE external_id=?")
      .get(oldId);
    const gmail = createMockGmail();
    gmail.users.getProfile.mockResolvedValue({ data: { messagesTotal: 1, historyId: "200" } });
    gmail.users.messages.list.mockResolvedValue({ data: { messages: [{ id: freshId }] } });
    gmail.users.history.list.mockImplementation(
      async ({ startHistoryId }: { startHistoryId: string }) => ({
        data: {
          historyId: "200",
          history:
            startHistoryId === "100" ? [{ messagesAdded: [{ message: { id: freshId } }] }] : [],
        },
      }),
    );
    gmail.users.messages.get.mockImplementation(async ({ id }: { id: string }) => ({
      data: makeGmailMessage(id, {
        internalDate: String(clock),
        date: new Date(clock).toUTCString(),
        subject: "Fictional fresh mail",
        labelIds: ["INBOX"],
      }),
    }));
    gmail.users.drafts.list.mockResolvedValue({
      data: { drafts: [{ id: "retained-container", message: { id: editedId } }] },
    });
    gmail.users.drafts.get.mockResolvedValue({
      data: {
        id: "retained-container",
        message: makeGmailMessage(editedId, {
          internalDate: String(Date.parse("2020-01-01T00:00:00Z")),
          date: "Wed, 01 Jan 2020 00:00:00 GMT",
          labelIds: ["DRAFT"],
        }),
      },
    });
    const source = createGmailSource(gmail, {
      accountId: "bare@example.com",
      now: () => clock,
      dataCutoff: "2025-01-01T00:00:00Z",
      importPolicy: { maxAge: "1d" },
      checkExistingExternalIds: async (ids) =>
        ids.filter(
          (id) =>
            !!db
              .prepare("SELECT 1 FROM documents WHERE source_id=? AND external_id=?")
              .get(sourceId, id),
        ),
      checkExistingDocumentVersions: async (expected) =>
        DOCUMENT_VERSION_READS.documentVersions(
          db,
          providerId,
          sourceId,
          expected.map((item) => item.externalId),
          [...expected],
          "",
        ).matchingIds,
    });
    const epoch = beginSyncAttempt(db, sourceId);
    const importPolicy = { config: { sources: { default: { maxAge: "1d" } } } };
    const scope: InventoryScope = {
      sourceId,
      providerId,
      deviceId: "collector",
      writeEpoch: epoch,
      policy: "1d",
      importPolicy,
      paramsFingerprint: sourceParamsFingerprint({}, "1d"),
    };
    const policy = { minObservations: 3, minAgeMs: 300, maxMarksPerSnapshot: 500 };
    let cursor: SyncCursor = { phase: "incremental", historyId: "100" };
    let seals = 0,
      withheld = 0,
      ordinary = 0;
    for (let observation = 0; observation < 3; observation++) {
      clock += day + 1;
      for (let tick = 0; tick < 8; tick++) {
        const result = await source.sync(cursor, {
          membershipInventory: membershipInventoryContext(db, scope),
        });
        expect(result.deletedExternalIds).toEqual([]);
        expect(result.documents.every((doc) => doc.externalId === freshId)).toBe(true);
        ordinary += result.documents.length;
        upsertDocuments(db, result.documents);
        cursor = JSON.parse(JSON.stringify(result.cursor)) as SyncCursor;
        expect(cursor).toMatchObject({ phase: "incremental", historyId: "200" });
        if (result.issues?.some((issue) => issue.code === "snapshot-withheld")) {
          withheld++;
          expect(result.hasMore).toBe(false);
        }
        if (!result.inventoryPage) continue;
        const page = { ...result.inventoryPage, paramsFingerprint: scope.paramsFingerprint };
        const accepted = db.transaction(() => appendMembershipInventory(db, scope, page))();
        expect(accepted).not.toBeNull();
        if (!page.seal) continue;
        seals++;
        const plan = computeSnapshotAbsencePlan(db, providerId, sourceId, [], policy, {
          inventory: { id: page.id, generation: accepted!.generation },
          observationId: page.id,
          membershipCoverage: "all-history",
          importPolicy,
          now: clock,
        });
        applySnapshotAbsencePlan(db, plan, epoch);
        break;
      }
    }
    clock += 301;
    const due = listDueAbsences(db, {
      dueBefore: clock - 300,
      minObservations: 3,
      limit: 20,
      importPolicy,
    });
    sweepDueAbsences(
      db,
      due.map((row) => row.documentId),
      { minObservations: 3, dueBefore: clock - 300, now: clock, deleteDocumentsByIds },
    );
    expect(ordinary).toBe(1);
    expect(db.prepare("SELECT 1 FROM documents WHERE external_id=?").get(freshId)).toBeDefined();
    expect(
      db.prepare("SELECT id,content,content_hash FROM documents WHERE external_id=?").get(oldId),
    ).toEqual(retained);
    expect(
      db.prepare("SELECT 1 FROM documents WHERE external_id=?").get("unrelated-old-mail"),
    ).toBeDefined();
    expect(seals).toBe(0);
    expect(withheld).toBeGreaterThan(0);
    expect(
      (cursor as { draftExternalIds?: Record<string, string> }).draftExternalIds?.[
        "retained-container"
      ],
    ).toBe(editedId);
    expect(
      gmail.users.drafts.get.mock.calls.filter(
        ([params]: [{ format?: string }]) => params.format === "full",
      ),
    ).toHaveLength(1);
  } finally {
    now.mockRestore();
    db.close();
  }
});
