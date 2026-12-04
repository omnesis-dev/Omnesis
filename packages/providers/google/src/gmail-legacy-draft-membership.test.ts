// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Database from "better-sqlite3";
import { computeContentHash } from "@omnesis/core";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { MembershipInventoryContext, SyncResult } from "@omnesis/source-sdk";
import type { GmailSyncCursor } from "./gmail.js";
import { createGmailSource, createMockGmail, makeGmailMessage } from "./testing/mock-google.js";

const NOW = Date.UTC(2026, 5, 10);
const DAY = 86_400_000;
const DRAFT_ID = "retained-draft-container";
const RAW_ID = "legacy-raw-draft-message";
const EDITED_ID = "current-draft-message";
const CANONICAL_ID = `gmail-draft:${DRAFT_ID}`;
const CUTOFF = "2025-01-01T00:00:00.000Z";

/** An installed legacy record; current source output is applied through an import-only filter. */
function retainedStore(externalId: string) {
  const db = new Database(":memory:");
  db.exec(
    "CREATE TABLE documents(external_id TEXT PRIMARY KEY,content TEXT NOT NULL,content_hash TEXT NOT NULL)",
  );
  const save = db.prepare("INSERT OR REPLACE INTO documents VALUES(?,?,?)");
  const remove = db.prepare("DELETE FROM documents WHERE external_id=?");
  save.run(
    externalId,
    "A retained fictional project outline.",
    computeContentHash("A retained fictional project outline."),
  );
  return {
    matching(expected: readonly { externalId: string; contentHash: string }[]) {
      return expected
        .filter(({ externalId, contentHash }) =>
          db
            .prepare("SELECT 1 FROM documents WHERE external_id=? AND content_hash=?")
            .get(externalId, contentHash),
        )
        .map(({ externalId }) => externalId);
    },
    apply(result: SyncResult, cutoff?: string) {
      db.transaction(() => {
        for (const document of result.documents) {
          if (cutoff && document.sourceCreatedAt && document.sourceCreatedAt < cutoff) continue;
          save.run(
            document.externalId,
            document.content,
            document.contentHash ?? computeContentHash(document.content),
          );
        }
        for (const id of result.deletedExternalIds) remove.run(id);
      })();
    },
    content: (id: string) =>
      db.prepare("SELECT content FROM documents WHERE external_id=?").pluck().get(id) as
        string | undefined,
    ids: () =>
      db
        .prepare("SELECT external_id FROM documents ORDER BY external_id")
        .all()
        .map((row) => (row as { external_id: string }).external_id),
    close: () => db.close(),
  };
}

function mailbox(messageId = EDITED_ID, createdAt = "2026-06-01T00:00:00.000Z") {
  const gmail = createMockGmail();
  gmail.users.getProfile.mockResolvedValue({ data: { messagesTotal: 0, historyId: "200" } });
  gmail.users.history.list.mockResolvedValue({ data: { history: [], historyId: "200" } });
  gmail.users.messages.list.mockResolvedValue({ data: { messages: [] } });
  gmail.users.drafts.list.mockResolvedValue({
    data: { drafts: [{ id: DRAFT_ID, message: { id: messageId } }] },
  });
  gmail.users.drafts.get.mockResolvedValue({
    data: {
      id: DRAFT_ID,
      message: makeGmailMessage(messageId, {
        internalDate: String(Date.parse(createdAt)),
        date: new Date(createdAt).toUTCString(),
        subject: "Fictional project outline",
        from: "maya@example.com",
        to: "jamie@example.org",
        labelIds: ["DRAFT"],
      }),
    },
  });
  return gmail;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
});
afterEach(() => vi.useRealTimers());

describe("Gmail legacy draft migration and staged membership", () => {
  test.each([403, 429, 500])(
    "an edited draft with unreadable canonical content (%s) cannot certify legacy raw absence",
    async (status) => {
      const gmail = mailbox();
      gmail.users.drafts.get.mockRejectedValue(
        Object.assign(new Error(`Draft read failed (${status})`), { code: status }),
      );
      const store = retainedStore(RAW_ID);
      try {
        let cursor: GmailSyncCursor = {
          phase: "incremental",
          historyId: "100",
        };
        let context: MembershipInventoryContext = { supported: true, generation: "initial-scope" };
        const seals: string[] = [];
        for (let tick = 0; tick < 12; tick++) {
          vi.setSystemTime(NOW + tick * DAY);
          const result = await createGmailSource(gmail, {
            importPolicy: { maxAge: null },
            checkExistingExternalIds: async (ids) => ids.filter((id) => store.ids().includes(id)),
            checkExistingDocumentVersions: async (expected) => store.matching(expected),
          }).sync(cursor, {
            membershipInventory: context,
          });
          const page = result.inventoryPage;
          if (page) {
            context = {
              supported: true,
              generation: page.sequence === 0 ? `scope-${page.id}` : context.generation,
              current: { id: page.id, nextSequence: page.sequence + 1, sealed: page.seal === true },
            };
            if (page.seal) seals.push(page.id);
          }
          store.apply(result);
          expect(result.deletedExternalIds).not.toContain(RAW_ID);
          expect(result.documents).toEqual([]);
          expect((result.cursor as GmailSyncCursor).drafts?.[DRAFT_ID]).toBeUndefined();
          cursor = JSON.parse(JSON.stringify(result.cursor)) as GmailSyncCursor;
        }
        expect(store.ids()).toEqual([RAW_ID]);
        expect(seals).toEqual([]);
        // One ordinary content reconciliation per fresh source/tick, never
        // another full-body request solely to assemble membership.
        expect(gmail.users.drafts.get).toHaveBeenCalledTimes(12);
        expect(gmail.users.messages.get).not.toHaveBeenCalled();
      } finally {
        store.close();
      }
    },
  );

  test.each(["namespaced", "raw"] as const)(
    "an admitted %s anchor retires a distinct raw revision and permits a seal",
    async (mode) => {
      const gmail = mailbox();
      const anchor = mode === "namespaced" ? CANONICAL_ID : RAW_ID;
      if (mode === "raw")
        gmail.users.messages.get.mockRejectedValue(
          Object.assign(new Error("Fictional prior raw revision is gone"), { code: 404 }),
        );
      const store = retainedStore(EDITED_ID);
      try {
        let cursor: GmailSyncCursor = {
          phase: "incremental",
          historyId: "100",
          draftExternalIds: { [DRAFT_ID]: anchor },
        };
        let context: MembershipInventoryContext = { supported: true, generation: "initial-scope" };
        let sealed = false;
        for (let tick = 0; tick < 8 && !sealed; tick++) {
          const result = await createGmailSource(gmail, {
            importPolicy: { maxAge: null },
            checkExistingExternalIds: async (ids) => ids.filter((id) => store.ids().includes(id)),
            checkExistingDocumentVersions: async (expected) => store.matching(expected),
          }).sync(cursor, {
            membershipInventory: context,
          });
          store.apply(result);
          const page = result.inventoryPage;
          if (page) {
            context = {
              supported: true,
              generation: page.sequence === 0 ? `scope-${page.id}` : context.generation,
              current: { id: page.id, nextSequence: page.sequence + 1, sealed: page.seal === true },
            };
            sealed = page.seal === true;
          }
          cursor = JSON.parse(JSON.stringify(result.cursor)) as GmailSyncCursor;
        }
        expect(store.ids()).toEqual([anchor]);
        expect(cursor.drafts).toEqual({ [DRAFT_ID]: EDITED_ID });
        expect(sealed).toBe(true);
        expect(
          gmail.users.drafts.get.mock.calls.filter(
            ([params]: [{ format?: string }]) => params.format === "full",
          ),
        ).toHaveLength(1);
      } finally {
        store.close();
      }
    },
  );

  test.each(["quiet", "draft-history"] as const)(
    "an age-filtered bare legacy draft cannot retire the only retained raw record (%s)",
    async (mode) => {
      const gmail = mailbox(RAW_ID, "2020-01-01T00:00:00.000Z");
      if (mode === "draft-history") {
        gmail.users.history.list.mockResolvedValue({
          data: { historyId: "200", history: [{ messagesAdded: [{ message: { id: RAW_ID } }] }] },
        });
        gmail.users.messages.get.mockResolvedValue({
          data: makeGmailMessage(RAW_ID, {
            internalDate: String(Date.parse("2020-01-01T00:00:00Z")),
            date: "Wed, 01 Jan 2020 00:00:00 GMT",
            labelIds: ["DRAFT"],
          }),
        });
      }
      const store = retainedStore(RAW_ID);
      try {
        const result = await createGmailSource(gmail, {
          dataCutoff: CUTOFF,
          importPolicy: { maxAge: "1y" },
          checkExistingExternalIds: async (ids) => ids.filter((id) => store.ids().includes(id)),
          checkExistingDocumentVersions: async (expected) => store.matching(expected),
        }).sync(
          {
            phase: "incremental",
            historyId: "100",
          },
          { membershipInventory: { supported: true, generation: "initial-scope" } },
        );
        store.apply(result, CUTOFF);
        expect(result.deletedExternalIds).not.toContain(RAW_ID);
        expect((result.cursor as GmailSyncCursor).drafts?.[DRAFT_ID]).toBeUndefined();
        expect(store.ids()).toEqual([RAW_ID]);
        expect(gmail.users.drafts.get).toHaveBeenCalledTimes(1);
      } finally {
        store.close();
      }
    },
  );

  test("a long-lived source repairs an untrusted legacy bookmark before retiring its raw copy", async () => {
    const gmail = mailbox(RAW_ID, "2020-01-01T00:00:00.000Z");
    gmail.users.drafts.get.mockResolvedValue({
      data: {
        id: DRAFT_ID,
        message: makeGmailMessage(RAW_ID, {
          internalDate: String(Date.parse("2020-01-01T00:00:00Z")),
          date: "Wed, 01 Jan 2020 00:00:00 GMT",
          labelIds: ["DRAFT"],
          payload: {
            mimeType: "text/plain",
            headers: [{ name: "Date", value: "Wed, 01 Jan 2020 00:00:00 GMT" }],
            body: { data: Buffer.from("Current fictional revision.").toString("base64url") },
          },
        }),
      },
    });
    const store = retainedStore(RAW_ID);
    store.apply({
      documents: [{ externalId: CANONICAL_ID, content: "An older fictional canonical revision." }],
      deletedExternalIds: [],
      cursor: null,
      hasMore: false,
    } as unknown as SyncResult);
    try {
      const source = createGmailSource(gmail, {
        importPolicy: { maxAge: null },
        checkExistingExternalIds: async (ids) => ids.filter((id) => store.ids().includes(id)),
        checkExistingDocumentVersions: async (expected) => store.matching(expected),
      });
      let cursor: GmailSyncCursor = {
        phase: "incremental",
        historyId: "100",
        drafts: { [DRAFT_ID]: RAW_ID },
      };
      let context: MembershipInventoryContext = { supported: true, generation: "scope" };
      let sealed = false;
      for (let tick = 0; tick < 8 && !sealed; tick++) {
        const result = await source.sync(cursor, { membershipInventory: context });
        if (tick === 0) expect(result.deletedExternalIds).not.toContain(RAW_ID);
        store.apply(result);
        expect(store.content(CANONICAL_ID)).toContain("Current fictional revision.");
        const page = result.inventoryPage;
        if (page) {
          context = {
            supported: true,
            generation: page.sequence === 0 ? `scope-${page.id}` : context.generation,
            current: { id: page.id, nextSequence: page.sequence + 1, sealed: page.seal === true },
          };
          sealed = page.seal === true;
        }
        cursor = JSON.parse(JSON.stringify(result.cursor)) as GmailSyncCursor;
      }
      expect(store.ids()).toEqual([CANONICAL_ID]);
      expect(sealed).toBe(true);
      expect(
        gmail.users.drafts.get.mock.calls.filter(
          ([params]: [{ format?: string }]) => params.format === "full",
        ),
      ).toHaveLength(1);
    } finally {
      store.close();
    }
  });

  test("a long-lived source cannot use its cached cutoff to retire an age-rejected replacement", async () => {
    const createdAt = new Date(NOW - DAY / 2).toISOString();
    const gmail = mailbox(RAW_ID, createdAt);
    const store = retainedStore(RAW_ID);
    store.apply({
      documents: [{ externalId: CANONICAL_ID, content: "An older fictional canonical revision." }],
      deletedExternalIds: [],
      cursor: null,
      hasMore: false,
    } as unknown as SyncResult);
    const source = createGmailSource(gmail, {
      dataCutoff: new Date(NOW - DAY).toISOString(),
      importPolicy: { maxAge: "1d" },
      checkExistingExternalIds: async (ids) => ids.filter((id) => store.ids().includes(id)),
      checkExistingDocumentVersions: async (expected) => store.matching(expected),
    });
    try {
      vi.setSystemTime(NOW + 2 * DAY);
      let cursor: GmailSyncCursor = {
        phase: "incremental",
        historyId: "100",
        drafts: { [DRAFT_ID]: RAW_ID },
      };
      let context: MembershipInventoryContext = { supported: true, generation: "scope" };
      for (let tick = 0; tick < 8; tick++) {
        const result = await source.sync(cursor, { membershipInventory: context });
        store.apply(result, new Date(Date.now() - DAY).toISOString());
        expect(result.deletedExternalIds).not.toContain(RAW_ID);
        expect(result.inventoryPage?.seal).not.toBe(true);
        const page = result.inventoryPage;
        if (page)
          context = {
            supported: true,
            generation: page.sequence === 0 ? `scope-${page.id}` : context.generation,
            current: { id: page.id, nextSequence: page.sequence + 1, sealed: false },
          };
        cursor = JSON.parse(JSON.stringify(result.cursor)) as GmailSyncCursor;
      }
      expect(store.ids()).toEqual([CANONICAL_ID, RAW_ID].sort());
      expect(
        gmail.users.drafts.get.mock.calls.every(
          ([params]: [{ format?: string }]) => params.format === "metadata",
        ),
      ).toBe(true);
    } finally {
      store.close();
    }
  });

  test("partial metadata cannot manufacture cutoff admission and uses bounded cancellation", async () => {
    const gmail = mailbox();
    gmail.users.drafts.get.mockResolvedValue({
      data: { message: { id: EDITED_ID, labelIds: ["DRAFT"] } },
    });
    const store = retainedStore(EDITED_ID);
    store.apply({
      documents: [{ externalId: CANONICAL_ID, content: "An older fictional canonical revision." }],
      deletedExternalIds: [],
      cursor: null,
      hasMore: false,
    } as unknown as SyncResult);
    try {
      const signal = new AbortController().signal;
      const result = await createGmailSource(gmail, {
        dataCutoff: CUTOFF,
        importPolicy: { maxAge: "1y" },
        checkExistingExternalIds: async (ids) => ids.filter((id) => store.ids().includes(id)),
        checkExistingDocumentVersions: async (expected) => store.matching(expected),
      }).sync(
        { phase: "incremental", historyId: "100", drafts: { [DRAFT_ID]: EDITED_ID } },
        {
          signal,
          run: {
            id: "metadata-deadline",
            reason: "manual",
            start: "resume",
            page: 0,
            deadline: Date.now() + 1_000,
          },
          membershipInventory: { supported: true, generation: "scope" },
        },
      );
      expect(result.deletedExternalIds).not.toContain(EDITED_ID);
      expect((result.cursor as GmailSyncCursor).draftDates).toBeUndefined();
      expect(gmail.users.drafts.get).toHaveBeenCalledWith(
        expect.objectContaining({ format: "metadata" }),
        { signal, timeout: 900, retry: false },
      );
    } finally {
      store.close();
    }
  });

  test("an existing canonical copy and historical map cannot certify an age-rejected replacement", async () => {
    const gmail = mailbox(EDITED_ID, "2020-01-01T00:00:00.000Z");
    const store = retainedStore(RAW_ID);
    store.apply({
      documents: [{ externalId: CANONICAL_ID, content: "An older fictional canonical revision." }],
      deletedExternalIds: [],
      cursor: null,
      hasMore: false,
    } as unknown as SyncResult);
    try {
      let cursor: GmailSyncCursor = {
        phase: "incremental",
        historyId: "100",
        drafts: { [DRAFT_ID]: EDITED_ID },
      };
      let context: MembershipInventoryContext = { supported: true, generation: "initial-scope" };
      for (let tick = 0; tick < 8; tick++) {
        vi.setSystemTime(NOW + tick * DAY);
        const result = await createGmailSource(gmail, {
          dataCutoff: CUTOFF,
          importPolicy: { maxAge: "1y" },
          checkExistingExternalIds: async (ids) => ids.filter((id) => store.ids().includes(id)),
          checkExistingDocumentVersions: async (expected) => store.matching(expected),
        }).sync(cursor, { membershipInventory: context });
        store.apply(result, CUTOFF);
        expect(result.deletedExternalIds).not.toContain(RAW_ID);
        expect(result.inventoryPage?.seal).not.toBe(true);
        const page = result.inventoryPage;
        if (page)
          context = {
            supported: true,
            generation: page.sequence === 0 ? `scope-${page.id}` : context.generation,
            current: { id: page.id, nextSequence: page.sequence + 1, sealed: false },
          };
        cursor = JSON.parse(JSON.stringify(result.cursor)) as GmailSyncCursor;
      }
      expect(store.ids()).toEqual([CANONICAL_ID, RAW_ID].sort());
      expect(
        gmail.users.drafts.get.mock.calls.every(
          ([params]: [{ format?: string }]) => params.format === "metadata",
        ),
      ).toBe(true);
      expect(gmail.users.drafts.get).toHaveBeenCalledTimes(1);
    } finally {
      store.close();
    }
  });

  test.each(["legacy-response", "missing-policy"] as const)(
    "older %s cannot certify a retained raw identity",
    async (mode) => {
      const gmail = mailbox(RAW_ID, new Date(NOW - DAY / 4).toISOString());
      const store = retainedStore(RAW_ID);
      try {
        const source = createGmailSource(gmail, {
          dataCutoff: mode === "missing-policy" ? new Date(NOW - DAY).toISOString() : undefined,
          importPolicy: mode === "missing-policy" ? undefined : { maxAge: null },
          checkExistingExternalIds: async (ids) => ids.filter((id) => store.ids().includes(id)),
          checkExistingDocumentVersions:
            mode === "legacy-response"
              ? async () => undefined
              : async (expected) => store.matching(expected),
        });
        let cursor: GmailSyncCursor = {
          phase: "incremental",
          historyId: "100",
        };
        let context: MembershipInventoryContext = { supported: true, generation: "scope" };
        for (let tick = 0; tick < 8; tick++) {
          vi.setSystemTime(NOW + tick * 3_600_000);
          const result = await source.sync(cursor, { membershipInventory: context });
          expect(result.deletedExternalIds).not.toContain(RAW_ID);
          expect(result.inventoryPage?.seal).not.toBe(true);
          store.apply(result);
          const page = result.inventoryPage;
          if (page)
            context = {
              supported: true,
              generation: page.sequence === 0 ? `scope-${page.id}` : context.generation,
              current: { id: page.id, nextSequence: page.sequence + 1, sealed: false },
            };
          cursor = JSON.parse(JSON.stringify(result.cursor)) as GmailSyncCursor;
        }
        expect(store.ids()).toEqual([RAW_ID]);
        expect(
          gmail.users.drafts.get.mock.calls.filter(
            ([params]: [{ format?: string }]) => params.format === "full",
          ),
        ).toHaveLength(1);
      } finally {
        store.close();
      }
    },
  );

  test.each(["upstream-deleted", "drafts-disabled"] as const)(
    "%s retains its existing explicit canonical deletion behavior",
    async (mode) => {
      const gmail = mailbox(RAW_ID);
      if (mode === "upstream-deleted") {
        gmail.users.drafts.list.mockResolvedValue({ data: { drafts: [] } });
      }
      const result = await createGmailSource(gmail, {
        indexDrafts: mode !== "drafts-disabled",
      }).sync(
        { phase: "incremental", historyId: "100", drafts: { [DRAFT_ID]: RAW_ID } },
        { membershipInventory: { supported: true, generation: "initial-scope" } },
      );
      expect(result.deletedExternalIds).toContain(CANONICAL_ID);
      expect((result.cursor as GmailSyncCursor).drafts).toBeUndefined();
      expect(gmail.users.drafts.get).not.toHaveBeenCalled();
      if (mode === "drafts-disabled") expect(gmail.users.drafts.list).not.toHaveBeenCalled();
    },
  );
});
