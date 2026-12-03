// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  encodeSourceState,
  isStateEnvelope,
  resolveSourceState,
  withVersionedState,
  type SyncCursor,
  type SyncResult,
} from "@omnesis/source-sdk";
import type { DocumentInput } from "@omnesis/types";
import { AppleIMessageSource } from "./imessage.js";
import { resolveAttachmentConfig } from "@omnesis/core";
import type { AppleProvider } from "./provider.js";
import { ChatDbFixture, imessageNs } from "./testing/imessage-chat-db.js";
import { historicalIMessageCursors } from "./testing/imessage-upgrade-cursors.js";
import { appleImessageStateSpec } from "./state.js";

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

function seedBacklog(fx: ChatDbFixture, chat: number): void {
  fx.db.transaction(() => {
    for (let i = 0; i < 510; i++) {
      fx.message({
        chats: [chat],
        date: imessageNs(new Date("2024-03-07T13:00:00Z")) + i * 1e9,
        fromMe: true,
        text: `Backlog message ${i}`,
      });
    }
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

  async function cycle(
    source: Pick<AppleIMessageSource, "sync">,
    cursor: SyncCursor,
  ): Promise<SyncResult> {
    for (let page = 0; page < 10; page++) {
      const result = await source.sync(cursor);
      expect(new Set(ids(result.documents)).size).toBe(result.documents.length);
      if (!result.hasMore) return result;
      cursor = result.cursor;
    }
    throw new Error("upgrade did not finish in ten pages");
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

  test.each(historicalIMessageCursors)(
    "$ref resumes a cycle interrupted between pages",
    async (fixture) => {
      seedBacklog(fx, chat);
      provider = await fx.provider();
      const resumed = await cycle(newSource(), cloneCursor(fixture.midCycleCursor));
      expect(resumed.progress?.phase).toBe("incremental");
      expect(resumed.cursor.lastRowId).toBe(514);
      expect(resumed.presentExternalIds?.sort()).toEqual(
        [...fixture.externalIds, `${PEER}:2024-03-07`].sort(),
      );
      expect(
        resumed.documents.find((document) => document.externalId === `${PEER}:2024-03-07`)?.content,
      ).toContain("Backlog message 509");
      const quiet = await newSource().sync(cloneCursor(resumed.cursor));
      expect(quiet.documents).toEqual([]);
      expect(quiet.cursor.lastRowId).toBe(514);
    },
  );

  function newHostedSource() {
    const source = newSource();
    return withVersionedState(
      { sync: (cursor) => source.sync(cursor), dispose: async () => source.dispose() },
      appleImessageStateSpec,
      { sourceId: SOURCE_ID },
    );
  }

  test.each(historicalIMessageCursors)(
    "$ref resumes bare and enveloped installed state through the host",
    async (fixture) => {
      seedBacklog(fx, chat);
      provider = await fx.provider();
      for (const checkpoint of [fixture.cursor, fixture.midCycleCursor]) {
        for (const enveloped of [false, true]) {
          const inner = appleImessageStateSpec.decode(cloneCursor(checkpoint));
          if (!inner) throw new Error("historical checkpoint was rejected");
          const stored = cloneCursor(
            enveloped
              ? encodeSourceState(appleImessageStateSpec, inner, { sourceId: SOURCE_ID })
              : checkpoint,
          );
          expect(
            resolveSourceState(appleImessageStateSpec, stored, { sourceId: SOURCE_ID }).kind,
          ).toBe("resume");
          const before = cloneCursor(stored);
          const source = newHostedSource();
          const result = await cycle(source, stored);
          expect(stored).toEqual(before);
          expect(result.progress?.phase).toBe("incremental");
          expect(isStateEnvelope(result.cursor)).toBe(true);
          const state = resolveSourceState(appleImessageStateSpec, result.cursor, {
            sourceId: SOURCE_ID,
          });
          expect(state.kind).toBe("resume");
          if (state.kind !== "resume") throw new Error("upgraded checkpoint did not resume");
          expect(state.state.lastRowId).toBe(514);
          expect(result.presentExternalIds?.sort()).toEqual(
            [...fixture.externalIds, `${PEER}:2024-03-07`].sort(),
          );
          const restarted = newHostedSource();
          expect((await restarted.sync(cloneCursor(result.cursor))).documents).toEqual([]);
        }
      }
    },
  );

  test("an enumeration query failure never becomes an empty deletion snapshot", async () => {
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
    const source = newSource();
    const cursor = cloneCursor(historicalIMessageCursors[0].cursor);
    const before = cloneCursor(cursor);
    await expect(source.sync(cursor)).rejects.toThrow("simulated message enumeration read failure");
    expect(cursor).toEqual(before);
    failing.mockRestore();
    const recovered = await source.sync(cursor);
    expect(recovered.presentExternalIds?.sort()).toEqual([
      ...historicalIMessageCursors[0].externalIds,
    ]);
    expect(recovered.cursor.lastRowId).toBe(4);
  });

  test("an existing main index repairs cutoff eligibility on the first upgraded verification", async () => {
    const fixture = historicalIMessageCursors.find((entry) => "secondsCutoffCursor" in entry)!;
    if (!("secondsCutoffCursor" in fixture)) throw new Error("missing historical cutoff cursor");
    fx.db.prepare("UPDATE message SET date = date / 1000000000").run();
    fx.db.prepare("UPDATE chat_message_join SET message_date = message_date / 1000000000").run();
    provider = await fx.provider();
    const source = newSource({ dataCutoff: "2024-02-01T00:00:00Z", verifiedMessagesPerRun: 1 });
    const result = await source.sync(cloneCursor(fixture.secondsCutoffCursor));
    expect(result.progress?.phase).toBe("incremental");
    expect(result.progress?.processed).toBe(0);
    expect(result.cursor.lastRowId).toBe(4);
    expect(ids(result.documents)).toEqual([`${PEER}:2024-02-05`]);
    // Limited imports preserve history even when the gateway predates import-window guards.
    expect(result.presentExternalIds).toBeUndefined();
    expect(
      (
        await newSource({ dataCutoff: "2024-02-01T00:00:00Z", verifiedMessagesPerRun: 1 }).sync(
          cloneCursor(result.cursor),
        )
      ).documents,
    ).toEqual([]);
  });

  test("main resumes its saved index after interruption and then catches a historical edit", async () => {
    seedBacklog(fx, chat);
    provider = await fx.provider();
    const first = await newSource().sync(null);
    expect(first.hasMore).toBe(true);
    expect(first.cursor.lastRowId).toBe(500);
    fx.db
      .prepare("UPDATE message SET text = ? WHERE ROWID = 1")
      .run("Changed between collector processes");
    const resumed = await cycle(newSource(), cloneCursor(first.cursor));
    const later = await newSource().sync(cloneCursor(resumed.cursor));
    const repaired = [...resumed.documents, ...later.documents].find(
      (document) => document.externalId === `${PEER}:2024-01-03`,
    );
    expect(repaired?.content).toContain("Changed between collector processes");
    expect(later.cursor.lastRowId).toBe(514);
  });

  test("a cutoff keeps eligible seconds-format messages and their attachments", async () => {
    // Backups from older Messages versions can retain second-based dates.
    fx.db.prepare("UPDATE message SET date = date / 1000000000").run();
    fx.db.prepare("UPDATE chat_message_join SET message_date = message_date / 1000000000").run();
    const attachment = fx.attachment("later.md", "text/markdown", "Attachment after the cutoff");
    fx.attach(3, attachment);
    provider = await fx.provider();
    const source = new AppleIMessageSource(provider, {
      sourceId: SOURCE_ID,
      providerId: "apple:test@example.com",
      dataCutoff: "2024-02-01T00:00:00Z",
      attachmentConfig: resolveAttachmentConfig({ extractAttachments: true }),
      extractAttachment: async (bytes) => ({
        text: Buffer.from(bytes).toString(),
        truncated: false,
      }),
    });
    sources.push(source);
    const result = await source.sync(null);
    const parent = result.documents.find(
      (document) => document.externalId === `${PEER}:2024-02-05`,
    );
    expect(parent?.content).toContain("Second historical message");
    const child = result.documents.find(
      (document) => document.metadata.documentType === "attachment",
    );
    expect(child?.content).toBe("Attachment after the cutoff");
    expect(result.presentExternalIds).toBeUndefined();
    expect(result.cursor.lastRowId).toBe(4);
    expect(result.progress?.total).toBe(2);
    expect(result.progress?.processed).toBe(2);
    expect((await source.sync(result.cursor)).documents).toEqual([]);
  });

  test.each([
    ["retargeted", "UPDATE message SET associated_message_guid = 'p:0/msg-3' WHERE ROWID = 4"],
    [
      "replaced by text",
      "UPDATE message SET associated_message_guid = NULL, associated_message_type = 0, text = 'Restored text' WHERE ROWID = 4",
    ],
  ])(
    "a reaction %s below the watermark is discovered within one verification walk",
    async (_name, mutation) => {
      provider = await fx.provider();
      const source = newSource({ verifiedMessagesPerRun: 1 });
      const initial = await source.sync(null);
      fx.db.prepare(mutation).run();
      let cursor = initial.cursor;
      const held = new Map(initial.documents.map((document) => [document.externalId, document]));
      for (let run = 0; run < 4; run++) {
        const result = await source.sync(cursor);
        cursor = result.cursor;
        for (const document of result.documents) held.set(document.externalId, document);
      }
      const fresh = await newSource().sync(null);
      expect([...held.values()].sort((a, b) => a.externalId.localeCompare(b.externalId))).toEqual(
        [...fresh.documents].sort((a, b) => a.externalId.localeCompare(b.externalId)),
      );
    },
  );

  test("a cutoff before the Apple epoch still verifies historical months", async () => {
    provider = await fx.provider();
    const source = newSource({ dataCutoff: "2000-01-01T00:00:00Z", verifiedMessagesPerRun: 1 });
    const initial = await source.sync(null);
    fx.db
      .prepare("UPDATE message SET text = 'Historical edit after settling' WHERE ROWID = 1")
      .run();
    let cursor = initial.cursor;
    const held = new Map(initial.documents.map((document) => [document.externalId, document]));
    for (let run = 0; run < 4; run++) {
      const result = await source.sync(cursor);
      cursor = result.cursor;
      for (const document of result.documents) held.set(document.externalId, document);
    }
    expect(held.get(`${PEER}:2024-01-03`)?.content).toContain("Historical edit after settling");
  });

  test("a full check reads actual message batches rather than the holes between ROWIDs", async () => {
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
    const result = await source.sync({ lastRowId: newest });
    expect(ranges).toBe(1);
    expect(result.cursor.lastRowId).toBe(newest);
    expect(result.presentExternalIds?.sort()).toEqual([
      ...historicalIMessageCursors[0].externalIds,
    ]);
  });
});
