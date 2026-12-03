// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { SyncCursor } from "@omnesis/source-sdk";
import type { DocumentInput } from "@omnesis/types";
import { AppleIMessageSource } from "./imessage.js";
import type { AppleProvider } from "./provider.js";
import { ChatDbFixture, imessageNs } from "./testing/imessage-chat-db.js";
import {
  historicalIMessageCursors,
  historicalLimitedCursors,
} from "./testing/imessage-release-cursors.js";

const PEER = "+15550100101";
const SOURCE_ID = "apple-imessage:test@example.com";

/** This history is also the input used to capture the historical cursors. */
function seedHistory(fx: ChatDbFixture): number {
  return fx.db.transaction(() => {
    const chat = fx.chat(PEER, [PEER]);
    const group = fx.chat("chat-upgrade-group", [PEER, "+15550100102"], "Example group");
    const handle = fx.handle(PEER);
    const first = fx.message({
      chats: [chat],
      date: imessageNs(new Date("2024-01-03T10:00:00Z")),
      handle,
      text: "First historical message",
    });
    fx.message({
      chats: [group],
      date: imessageNs(new Date("2024-01-04T11:00:00Z")),
      handle,
      text: "Group historical message",
    });
    fx.message({
      chats: [chat],
      date: imessageNs(new Date("2024-02-05T12:00:00Z")),
      fromMe: true,
      text: "Second historical message",
    });
    fx.message({
      chats: [chat],
      date: imessageNs(new Date("2024-02-06T12:00:00Z")),
      handle,
      reaction: { target: first.guid, type: 2000, form: "p" },
    });
    return chat;
  })();
}

function ids(documents: readonly DocumentInput[]): string[] {
  return documents.map((document) => document.externalId).sort();
}

function cloneCursor(cursor: unknown): SyncCursor {
  return JSON.parse(JSON.stringify(cursor)) as SyncCursor;
}

describe("iMessage collector upgrades", () => {
  let directory: string;
  let fx: ChatDbFixture;
  let provider: AppleProvider | undefined;
  const sources: AppleIMessageSource[] = [];
  let chat: number;

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), "imessage-upgrade-"));
    fx = new ChatDbFixture(directory);
    chat = seedHistory(fx);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    for (const source of sources) source.dispose();
    sources.length = 0;
    await provider?.disconnect();
    provider = undefined;
    fx.close();
    rmSync(directory, { recursive: true, force: true });
  });

  function newSource(
    options: { dataCutoff?: string; verifiedMessagesPerRun?: number } = {},
  ): AppleIMessageSource {
    const source = new AppleIMessageSource(provider!, {
      sourceId: SOURCE_ID,
      providerId: "apple:test@example.com",
      ...options,
    });
    sources.push(source);
    return source;
  }

  test.each(historicalIMessageCursors)(
    "$ref keeps the watermark and document identities",
    async (fixture) => {
      provider = await fx.provider();
      const source = newSource();
      const migrated = await source.sync(cloneCursor(fixture.cursor));
      expect(migrated.progress?.phase).toBe("incremental");
      expect(migrated.progress?.processed).toBe(0);
      expect(migrated.cursor.lastRowId).toBe(fixture.cursor.lastRowId);
      expect(migrated.presentExternalIds?.sort()).toEqual([...fixture.externalIds]);
      expect(migrated.deletedExternalIds).toEqual([]);
      expect(
        ids(migrated.documents).every((id) => fixture.externalIds.some((old) => old === id)),
      ).toBe(true);

      // A second collector process uses the migrated state without replaying history.
      const restarted = newSource();
      const quiet = await restarted.sync(cloneCursor(migrated.cursor));
      expect(quiet.documents).toEqual([]);
      expect(quiet.cursor.lastRowId).toBe(4);

      fx.message({
        chats: [chat],
        date: imessageNs(new Date("2024-02-05T13:00:00Z")),
        fromMe: true,
        text: "New message after upgrading",
      });
      const advanced = await restarted.sync(quiet.cursor);
      expect(advanced.progress?.phase).toBe("incremental");
      expect(advanced.progress?.processed).toBe(1);
      expect(advanced.cursor.lastRowId).toBe(5);
      expect(ids(advanced.documents)).toEqual([`${PEER}:2024-02-05`]);
      expect(advanced.documents[0]!.content).toContain("Second historical message");
      expect(advanced.documents[0]!.content).toContain("New message after upgrading");
      expect(advanced.presentExternalIds?.sort()).toEqual([...fixture.externalIds]);

      fx.deleteChat(2);
      const removed = await restarted.sync(advanced.cursor);
      expect(removed.presentExternalIds?.sort()).toEqual(
        fixture.externalIds.filter((id) => !id.startsWith("chat-upgrade-group:")),
      );
      expect(removed.cursor.lastRowId).toBe(5);
    },
  );

  test.each(
    historicalIMessageCursors.flatMap((fixture) => [
      { fixture, limited: false },
      { fixture, limited: true },
    ]),
  )(
    "$fixture.ref limited=$limited read failure never becomes an empty deletion snapshot",
    async ({ fixture, limited }) => {
      provider = await fx.provider();
      const db = provider.getIMessageDb()!;
      const prepare = db.prepare.bind(db);
      let maxReads = 0;
      const failing = vi.spyOn(db, "prepare").mockImplementation((sql) => {
        if (
          sql.includes("SELECT COALESCE(MAX(ROWID), 0) as maxRowId FROM message") &&
          ++maxReads === 2
        ) {
          throw new Error("simulated message enumeration read failure");
        }
        return prepare(sql);
      });
      const source = newSource(limited ? { dataCutoff: "2024-02-01T00:00:00Z" } : {});
      const cursor = cloneCursor(fixture.cursor);
      const before = cloneCursor(cursor);
      await expect(source.sync(cursor)).rejects.toThrow(
        "simulated message enumeration read failure",
      );
      expect(cursor).toEqual(before);
      failing.mockRestore();
      const recovered = await source.sync(cursor);
      expect(recovered.presentExternalIds?.sort()).toEqual(
        limited ? undefined : [...fixture.externalIds],
      );
      expect(recovered.cursor.lastRowId).toBe(4);
    },
  );

  test.each(historicalIMessageCursors)(
    "$ref full verification steps actual rows across sparse ROWIDs",
    async (fixture) => {
      const newest = 1_000_000_000_000;
      fx.db.prepare("UPDATE message SET ROWID = ? WHERE ROWID = 4").run(newest);
      fx.db.prepare("UPDATE chat_message_join SET message_id = ? WHERE message_id = 4").run(newest);
      provider = await fx.provider();
      const source = newSource();
      type Reader = { fetchMessageRows: (...args: unknown[]) => unknown };
      const reader = source as unknown as Reader;
      const original = reader.fetchMessageRows.bind(reader);
      let ranges = 0;
      vi.spyOn(reader, "fetchMessageRows").mockImplementation((...args) => {
        const where = String(args[1]);
        if (where.includes("m.ROWID > ? AND m.ROWID <= ?")) {
          ranges++;
          // A regression fails immediately rather than scheduling fifty million empty reads.
          if (ranges > 2) throw new Error("full snapshot scans empty ROWID ranges");
        }
        return original(...args);
      });
      const cursor = { ...cloneCursor(fixture.cursor), lastRowId: newest };
      const result = await source.sync(cursor);
      expect(ranges).toBe(1);
      expect(result.cursor.lastRowId).toBe(newest);
      expect(result.presentExternalIds?.sort()).toEqual([...fixture.externalIds]);
    },
  );
  test.each(historicalLimitedCursors)(
    "$ref limited imports never send filtered omission evidence to an old receiver",
    async (fixture) => {
      provider = await fx.provider();
      const clock = vi.spyOn(Date, "now");
      const start = Date.parse("2026-06-01T00:00:00Z");
      let cursor = cloneCursor(fixture.cursor);
      for (let day = 0; day < 3; day++) {
        clock.mockReturnValue(start + day * 86400000);
        // Recreate the source to exercise the persisted cursor, not in-memory suppression.
        const source = newSource({ dataCutoff: "2024-02-01T00:00:00Z" });
        const result = await source.sync(cursor);
        expect(result.presentExternalIds).toBeUndefined();
        expect(result.deletedExternalIds).toEqual([]);
        expect(result.cursor.lastRowId).toBe(4);
        cursor = cloneCursor(result.cursor);
      }
      fx.message({
        chats: [chat],
        date: imessageNs(new Date("2024-02-05T13:00:00Z")),
        fromMe: true,
        text: "Live message during a limited import",
      });
      const live = await newSource({ dataCutoff: "2024-02-01T00:00:00Z" }).sync(cursor);
      expect(live.cursor.lastRowId).toBe(5);
      expect(ids(live.documents)).toEqual([`${PEER}:2024-02-05`]);
      expect(live.documents[0]!.content).toContain("Live message during a limited import");
      expect(live.presentExternalIds).toBeUndefined();
      fx.deleteChat(2);
      const deleted = await newSource({ dataCutoff: "2024-02-01T00:00:00Z" }).sync(live.cursor);
      expect(deleted.presentExternalIds).toBeUndefined();
      expect(deleted.deletedExternalIds).toEqual([]);
      // Removing the import limit restores complete membership and ordinary deletion detection.
      const unlimited = await newSource().sync(deleted.cursor);
      expect(unlimited.presentExternalIds?.sort()).toEqual([
        `${PEER}:2024-01-03`,
        `${PEER}:2024-02-05`,
      ]);
    },
  );
  test.each(historicalLimitedCursors)(
    "$ref removing a quiet expired cutoff relists unchanged surviving membership",
    async (fixture) => {
      provider = await fx.provider();
      const clock = vi.spyOn(Date, "now");
      const start = Date.parse("2026-06-01T00:00:00Z");
      clock.mockReturnValue(start);
      // The gateway may still hold these older days, but the limited index
      // never includes them. Their removal therefore changes no surviving day.
      fx.deleteChat(2);
      fx.deleteMessage(1);
      const limited = newSource({ dataCutoff: "2024-02-01T00:00:00Z" });
      const first = await limited.sync(cloneCursor(fixture.cursor));
      clock.mockReturnValue(start + 4 * 86400000);
      const quiet = await limited.sync(first.cursor);
      expect(quiet.documents).toEqual([]);
      expect(quiet.presentExternalIds).toBeUndefined();
      const unlimited = await newSource().sync(cloneCursor(quiet.cursor));
      expect(unlimited.documents).toEqual([]);
      expect(unlimited.presentExternalIds).toEqual([`${PEER}:2024-02-05`]);
    },
  );
});
