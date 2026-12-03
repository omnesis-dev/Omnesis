// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Database from "better-sqlite3";
import { expect, test, vi } from "vitest";
import { sourceParamsFingerprint } from "@omnesis/core";
import { ProviderId, SourceId, type DocumentInput } from "@omnesis/types";
import { createDatabase, upsertDocuments, deleteDocumentsByIds } from "../../db.js";
import { DOCUMENT_VERSION_READS } from "../document-version-reads.js";
import {
  computeSnapshotAbsencePlan,
  applySnapshotAbsencePlan,
  listDueAbsences,
  sweepDueAbsences,
} from "./AbsenceRepository.js";
import { beginSyncAttempt } from "./SyncStateRepository.js";
import type { SyncCursor } from "@omnesis/source-sdk";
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
} from "./MembershipInventoryRepository.js";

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

test("an exact already-stored aged draft retains both identities without blocking unrelated old-mail absence", async () => {
  const db = createDatabase(":memory:");
  const day = 86_400_000;
  let clock = Date.UTC(2026, 5, 10);
  const now = vi.spyOn(Date, "now").mockImplementation(() => clock);
  const sourceId = "gmail:retention@example.com",
    providerId = "google:retention@example.com";
  const draftId = "retained-container",
    rawId = "retained-raw",
    canonicalId = `gmail-draft:${draftId}`;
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
    // Obtain the actual canonical version and date cache through an ordinary unlimited content read.
    const materialized = await createGmailSource(gmail, {
      ...options,
      importPolicy: { maxAge: null },
    }).sync({ phase: "incremental", historyId: "100" });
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
    const retained = db
      .prepare(
        "SELECT id,external_id,content_hash FROM documents WHERE external_id IN (?,?) ORDER BY external_id",
      )
      .all(rawId, canonicalId);
    expect(
      await versions([{ externalId: canonicalId, contentHash: canonical!.contentHash! }]),
    ).toEqual([canonicalId]);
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
    expect(seals).toBe(3);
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
    expect(
      db.prepare("SELECT 1 FROM documents WHERE external_id='unrelated-deleted-mail'").get(),
    ).toBeUndefined();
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
    expect(gmail.users.messages.get).not.toHaveBeenCalled();
  } finally {
    now.mockRestore();
    db.close();
  }
});
