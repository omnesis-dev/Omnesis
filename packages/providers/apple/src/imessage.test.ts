// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, test, expect, beforeEach, afterEach, vi } from "vitest";
import Database from "better-sqlite3";
type Db = Database.Database;
import {
  AudioRejectedError,
  AudioUnreadableError,
  MAX_TRANSCRIBE_AUDIO_BYTES,
  resolveAttachmentConfig,
} from "@omnesis/core";
import { SourceId, ProviderId, SyncError } from "@omnesis/types";
import { fakePreviewSink, type FakePreviewSink } from "@omnesis/source-sdk/testing";
import { AppleProvider } from "./provider.js";
import {
  AppleIMessageSource,
  IMESSAGE_MEDIA_RENDER_VERSION,
  MAX_MEDIA_BACKFILL_ATTACHMENTS_PER_PASS,
  MAX_MEDIA_BACKFILL_DAYS_PER_PASS,
} from "./imessage.js";
import { addContact, createAddressBook, renameContact } from "./testing/address-book-fixture.js";
import { IMessageTranscriptCache } from "./imessage-transcript-cache.js";
import { validateAppleIMessageSyncCursor, type AppleIMessageSyncCursor } from "./imessage-types.js";
import { DayIndex, type IMessageDayIndexData } from "./imessage-day-index.js";
import { legacySnapshot } from "./testing/imessage-legacy-snapshot.js";
import type { AttachmentExtractFn, AudioTranscribeFn, ExtractionResult } from "@omnesis/core";
import type { DocumentInput } from "@omnesis/types";
import type { SyncCursor } from "@omnesis/source-sdk";
import {
  existsSync,
  statSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
  mkdirSync,
  readFileSync,
  truncateSync,
  utimesSync,
} from "node:fs";
import { join } from "node:path";
import { tmpdir, homedir } from "node:os";

// iMessage dates are nanoseconds since 2001-01-01
// Helper: convert a JS Date to iMessage nanoseconds
function dateToImessageNs(date: Date): number {
  const unixSeconds = date.getTime() / 1000;
  const appleSeconds = unixSeconds - 978307200;
  return appleSeconds * 1e9;
}

const DATE_2024_03_08_10AM = dateToImessageNs(new Date("2024-03-08T10:00:00Z"));
const DATE_2024_03_08_11AM = dateToImessageNs(new Date("2024-03-08T11:00:00Z"));
const DATE_2024_03_09_10AM = dateToImessageNs(new Date("2024-03-09T10:00:00Z"));

/**
 * Build a minimal typedstream attributedBody blob for testing.
 */
function buildAttributedBody(text: string): Buffer {
  const prefix = Buffer.from([0x04, 0x0b, ...Buffer.from("streamtype")]);
  const nsString = Buffer.from("NSString");
  const classMarker = Buffer.from([0x01, 0x94, 0x84, 0x01]);
  const textBuf = Buffer.from(text, "utf-8");
  let lengthBytes: Buffer;
  if (textBuf.length < 0x80) {
    lengthBytes = Buffer.from([textBuf.length]);
  } else {
    lengthBytes = Buffer.from([0x81, (textBuf.length >> 8) & 0xff, textBuf.length & 0xff]);
  }
  const marker = Buffer.from([0x2b]);
  return Buffer.concat([prefix, nsString, classMarker, marker, lengthBytes, textBuf]);
}

/**
 * Create a test chat.db with the core tables.
 */
function createTestDb(dbPath: string): Db {
  const db = new Database(dbPath);

  db.exec(`
    CREATE TABLE handle (
      ROWID INTEGER PRIMARY KEY,
      id TEXT,
      country TEXT,
      service TEXT
    );

    CREATE TABLE chat (
      ROWID INTEGER PRIMARY KEY,
      guid TEXT,
      style INTEGER,
      chat_identifier TEXT,
      service_name TEXT,
      display_name TEXT
    );

    CREATE TABLE message (
      ROWID INTEGER PRIMARY KEY,
      guid TEXT,
      text TEXT,
      attributedBody BLOB,
      handle_id INTEGER DEFAULT 0,
      date INTEGER DEFAULT 0,
      is_from_me INTEGER DEFAULT 0,
      is_system_message INTEGER DEFAULT 0,
      service TEXT DEFAULT 'iMessage',
      cache_has_attachments INTEGER DEFAULT 0,
      associated_message_guid TEXT,
      associated_message_type INTEGER DEFAULT 0,
      associated_message_emoji TEXT,
      reply_to_guid TEXT,
      thread_originator_guid TEXT,
      group_title TEXT
    );

    CREATE TABLE chat_message_join (
      chat_id INTEGER,
      message_id INTEGER
    );

    CREATE TABLE chat_handle_join (
      chat_id INTEGER,
      handle_id INTEGER
    );

    CREATE TABLE attachment (
      ROWID INTEGER PRIMARY KEY,
      guid TEXT,
      filename TEXT,
      mime_type TEXT,
      uti TEXT,
      transfer_name TEXT,
      total_bytes INTEGER DEFAULT 0
    );

    CREATE TABLE message_attachment_join (
      message_id INTEGER,
      attachment_id INTEGER
    );

  `);

  return db;
}

function insertHandle(db: Db, rowId: number, id: string, service = "iMessage") {
  db.prepare("INSERT INTO handle (ROWID, id, service) VALUES (?, ?, ?)").run(rowId, id, service);
}

function insertChat(
  db: Db,
  rowId: number,
  chatIdentifier: string,
  opts: {
    style?: number;
    displayName?: string;
    service?: string;
    handleIds?: number[];
    guid?: string;
  } = {},
) {
  db.prepare(
    "INSERT INTO chat (ROWID, guid, style, chat_identifier, service_name, display_name) VALUES (?, ?, ?, ?, ?, ?)",
  ).run(
    rowId,
    opts.guid ?? `chat-${rowId}`,
    opts.style ?? 45,
    chatIdentifier,
    opts.service ?? "iMessage",
    opts.displayName ?? null,
  );
  // Wire chat_handle_join rows so the new handleCount-based isGroup
  // derivation can see this chat's participants. Tests opting into group
  // shape pass `handleIds: [1, 2, 3]`; 1-on-1 tests pass `[1]`.
  for (const handleId of opts.handleIds ?? []) {
    db.prepare("INSERT INTO chat_handle_join (chat_id, handle_id) VALUES (?, ?)").run(
      rowId,
      handleId,
    );
  }
}

function insertMessage(
  db: Db,
  rowId: number,
  chatId: number,
  opts: {
    text?: string | null;
    attributedBody?: Buffer | null;
    handleId?: number;
    date?: number;
    isFromMe?: boolean;
    isSystemMessage?: boolean;
    service?: string;
    hasAttachments?: boolean;
    associatedMessageGuid?: string;
    associatedMessageType?: number;
    associatedMessageEmoji?: string;
    guid?: string;
  } = {},
) {
  const guid = opts.guid ?? `msg-${rowId}`;
  db.prepare(
    `INSERT INTO message (ROWID, guid, text, attributedBody, handle_id, date, is_from_me,
       is_system_message, service, cache_has_attachments, associated_message_guid,
       associated_message_type, associated_message_emoji)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    rowId,
    guid,
    opts.text ?? null,
    opts.attributedBody ?? null,
    opts.handleId ?? 0,
    opts.date ?? DATE_2024_03_08_10AM,
    opts.isFromMe ? 1 : 0,
    opts.isSystemMessage ? 1 : 0,
    opts.service ?? "iMessage",
    opts.hasAttachments ? 1 : 0,
    opts.associatedMessageGuid ?? null,
    opts.associatedMessageType ?? 0,
    opts.associatedMessageEmoji ?? null,
  );
  db.prepare("INSERT INTO chat_message_join (chat_id, message_id) VALUES (?, ?)").run(
    chatId,
    rowId,
  );
}

function insertAttachment(
  db: Db,
  attId: number,
  messageId: number,
  opts: {
    filename?: string;
    mimeType?: string;
    uti?: string;
    transferName?: string;
    totalBytes?: number;
    guid?: string;
  } = {},
) {
  db.prepare(
    "INSERT INTO attachment (ROWID, guid, filename, mime_type, uti, transfer_name, total_bytes) VALUES (?, ?, ?, ?, ?, ?, ?)",
  ).run(
    attId,
    opts.guid ?? `att-${attId}`,
    opts.filename ?? null,
    opts.mimeType ?? null,
    opts.uti ?? null,
    opts.transferName ?? null,
    opts.totalBytes ?? 0,
  );
  db.prepare("INSERT INTO message_attachment_join (message_id, attachment_id) VALUES (?, ?)").run(
    messageId,
    attId,
  );
}

/** The day records a cursor carries, by day-chat. */
function dayRecords(cursor: SyncCursor): Map<string, string> {
  const index = DayIndex.decode((cursor as { dayIndex?: IMessageDayIndexData }).dayIndex);
  return new Map(index.keys().map((key) => [key, index.get(key)!]));
}

/**
 * The cursor a release before the day index would hold at the same point:
 * every day's full signature as that release computed it, and no index.
 */
function legacyCursor(
  cursor: SyncCursor,
  daySignatures: Record<string, string>,
): AppleIMessageSyncCursor {
  const { dayIndex: _dayIndex, ...rest } = cursor as AppleIMessageSyncCursor;
  return { ...rest, lastSnapshotSignature: "legacy", lastDaySignatures: daySignatures };
}

describe("AppleIMessageSource", () => {
  let tmpDir: string;
  let testDb: Db;
  let provider: AppleProvider;
  let source: AppleIMessageSource;
  const instances = new Set<AppleIMessageSource>();
  function createSource(...args: ConstructorParameters<typeof AppleIMessageSource>) {
    const instance = new AppleIMessageSource(...args);
    instances.add(instance);
    return instance;
  }

  beforeEach(async () => {
    tmpDir = mkdtempSync(join(tmpdir(), "apple-imessage-test-"));
    const dbPath = join(tmpDir, "chat.db");
    testDb = createTestDb(dbPath);

    // Add a basic handle and chat
    insertHandle(testDb, 1, "+14085550123");
    insertHandle(testDb, 2, "friend@example.com");
    insertChat(testDb, 1, "+14085550123", { style: 43, handleIds: [1] });
    insertChat(testDb, 2, "chat-group-1", { style: 45, displayName: "Family", handleIds: [1, 2] });

    provider = new AppleProvider({
      notesDbPath: join(tmpDir, "nonexistent.sqlite"),
      remindersDirPath: join(tmpDir, "nonexistent-dir"),
      imessageDbPath: dbPath,
      // Never the Mac's real address book, whatever host runs the tests.
      contactsDirPath: join(tmpDir, "nonexistent-address-book"),
      accountId: "test@icloud.com",
    });
    await provider.initialize();
    await provider.authenticate();
    source = createSource(provider, {
      sourceId: "apple-imessage:test@icloud.com",
      providerId: "apple:test@icloud.com",
    });
  });

  afterEach(async () => {
    vi.useRealTimers();
    for (const instance of instances) instance.dispose();
    instances.clear();
    testDb.close();
    await provider.disconnect();
    rmSync(tmpDir, { recursive: true, force: true });
  });

  test("has correct id and providerId", () => {
    expect(source.id).toBe(SourceId("apple-imessage:test@icloud.com"));
    expect(source.providerId).toBe(ProviderId("apple:test@icloud.com"));
  });

  test("a sync from an empty cursor sends every day again, each with its chat", async () => {
    insertMessage(testDb, 1, 1, { text: "First", handleId: 1, date: DATE_2024_03_08_10AM });
    insertMessage(testDb, 2, 2, { text: "Second", handleId: 2, date: DATE_2024_03_08_11AM });
    insertMessage(testDb, 3, 2, { text: "Third", handleId: 1, date: DATE_2024_03_09_10AM });

    const first = await source.sync(null);
    const settled = await source.sync(first.cursor);
    expect(settled.documents).toHaveLength(0);

    // What a resync does: the same source is read again with no cursor.
    const again = await source.sync(null);

    const days = (result: typeof first) =>
      result.documents
        .map((doc) => [doc.externalId, doc.metadata.extra?.chatIdentifier])
        .sort((a, b) => String(a[0]).localeCompare(String(b[0])));
    expect(days(again)).toEqual([
      ["+14085550123:2024-03-08", "+14085550123"],
      ["chat-group-1:2024-03-08", "chat-group-1"],
      ["chat-group-1:2024-03-09", "chat-group-1"],
    ]);
    expect(days(again)).toEqual(days(first));
    expect(again.hasMore).toBe(false);
  });

  test("returns empty result when no messages", async () => {
    const result = await source.sync(null);
    expect(result.documents).toHaveLength(0);
    expect(result.hasMore).toBe(false);
  });

  test("syncs a single text message", async () => {
    insertMessage(testDb, 1, 1, {
      text: "Hello there!",
      handleId: 1,
      date: DATE_2024_03_08_10AM,
    });

    const result = await source.sync(null);
    expect(result.documents).toHaveLength(1);

    const doc = result.documents[0];
    expect(doc.title).toContain("+14085550123");
    expect(doc.title).toContain("2024-03-08");
    expect(doc.content).toContain("Hello there!");
    expect(doc.externalId).toBe("+14085550123:2024-03-08");
    expect(doc.metadata.documentType).toBe("conversation");
    expect(doc.metadata.extra?.messageCount).toBe(1);
  });

  test("extracts text from attributedBody when text is null", async () => {
    insertMessage(testDb, 1, 1, {
      text: null,
      attributedBody: buildAttributedBody("Body from attributed"),
      handleId: 1,
      date: DATE_2024_03_08_10AM,
    });

    const result = await source.sync(null);
    expect(result.documents).toHaveLength(1);
    expect(result.documents[0].content).toContain("Body from attributed");
  });

  test("groups messages per-day-per-chat", async () => {
    // Same chat, same day → 1 document
    insertMessage(testDb, 1, 1, { text: "Hello", handleId: 1, date: DATE_2024_03_08_10AM });
    insertMessage(testDb, 2, 1, { text: "Hi!", isFromMe: true, date: DATE_2024_03_08_11AM });

    const result = await source.sync(null);
    expect(result.documents).toHaveLength(1);
    expect(result.documents[0].content).toContain("Hello");
    expect(result.documents[0].content).toContain("Hi!");
    expect(result.documents[0].metadata.extra?.messageCount).toBe(2);
  });

  test("different chats produce different documents", async () => {
    insertMessage(testDb, 1, 1, { text: "Chat 1 msg", handleId: 1, date: DATE_2024_03_08_10AM });
    insertMessage(testDb, 2, 2, { text: "Chat 2 msg", handleId: 2, date: DATE_2024_03_08_10AM });

    const result = await source.sync(null);
    expect(result.documents).toHaveLength(2);

    const titles = result.documents.map((d) => d.title);
    expect(titles.some((t) => t.includes("+14085550123"))).toBe(true);
    expect(titles.some((t) => t.includes("Family"))).toBe(true);
  });

  test("two Mac stores converge on 1:1, group, and attachment identities despite different local row ids", async () => {
    testDb.prepare("UPDATE chat SET chat_identifier = ? WHERE ROWID = 2").run("cloud-group-chat");
    insertMessage(testDb, 100, 1, {
      guid: "cloud-message-one-to-one",
      text: "The fictional review is ready.",
      handleId: 1,
      date: DATE_2024_03_08_10AM,
    });
    insertMessage(testDb, 200, 2, {
      guid: "cloud-message-group",
      text: "Please read the attached outline.",
      handleId: 2,
      date: DATE_2024_03_08_11AM,
      hasAttachments: true,
    });
    const firstAttachmentDir = join(tmpDir, "first-host");
    mkdirSync(firstAttachmentDir);
    const firstAttachmentPath = join(firstAttachmentDir, "outline.pdf");
    writeFileSync(firstAttachmentPath, "fictional outline");
    insertAttachment(testDb, 300, 200, {
      guid: "local-attachment-guid-a",
      filename: firstAttachmentPath,
      mimeType: "application/pdf",
      transferName: "outline.pdf",
      totalBytes: 2048,
    });

    const replicaPath = join(tmpDir, "chat-replica.db");
    const replicaDb = createTestDb(replicaPath);
    insertHandle(replicaDb, 101, "+14085550123");
    insertHandle(replicaDb, 202, "friend@example.com");
    // chat.guid is synchronized through iCloud like message guids, so both stores agree on it.
    insertChat(replicaDb, 110, "+14085550123", { style: 43, handleIds: [101], guid: "chat-1" });
    insertChat(replicaDb, 220, "cloud-group-chat", {
      guid: "chat-2",
      style: 45,
      displayName: "Family",
      handleIds: [101, 202],
    });
    insertMessage(replicaDb, 1100, 110, {
      guid: "cloud-message-one-to-one",
      text: "The fictional review is ready.",
      handleId: 101,
      date: DATE_2024_03_08_10AM,
    });
    insertMessage(replicaDb, 2200, 220, {
      guid: "cloud-message-group",
      text: "Please read the attached outline.",
      handleId: 202,
      date: DATE_2024_03_08_11AM,
      hasAttachments: true,
    });
    const secondAttachmentDir = join(tmpDir, "second-host");
    mkdirSync(secondAttachmentDir);
    const secondAttachmentPath = join(secondAttachmentDir, "outline.pdf");
    writeFileSync(secondAttachmentPath, "fictional outline");
    insertAttachment(replicaDb, 3300, 2200, {
      guid: "local-attachment-guid-b",
      filename: secondAttachmentPath,
      mimeType: "application/pdf",
      transferName: "outline.pdf",
      totalBytes: 2048,
    });
    const replicaProvider = new AppleProvider({
      notesDbPath: join(tmpDir, "nonexistent-notes-replica"),
      remindersDirPath: join(tmpDir, "nonexistent-reminders-replica"),
      imessageDbPath: replicaPath,
      contactsDirPath: join(tmpDir, "nonexistent-address-book-replica"),
      accountId: "test@icloud.example",
    });
    const extractAttachment: AttachmentExtractFn = async () => ({
      text: "Extracted fictional outline",
      pages: 1,
      truncated: false,
    });
    const firstSource = createSource(provider, {
      sourceId: "apple-imessage:test@icloud.example",
      providerId: "apple:test@icloud.example",
      attachmentConfig: resolveAttachmentConfig({ extractAttachments: true }),
      extractAttachment,
    });
    try {
      await replicaProvider.initialize();
      await replicaProvider.authenticate();
      const replicaSource = createSource(replicaProvider, {
        sourceId: "apple-imessage:test@icloud.example",
        providerId: "apple:test@icloud.example",
        attachmentConfig: resolveAttachmentConfig({ extractAttachments: true }),
        extractAttachment,
      });
      try {
        // Cloud-synchronized identifiers and content are identical while
        // every SQLite-local primary key, foreign key, GUID, and path differs.
        const first = await firstSource.sync(null);
        const second = await replicaSource.sync(null);
        const byExternalId = <T extends { externalId: string }>(documents: T[]) =>
          [...documents].sort((a, b) => a.externalId.localeCompare(b.externalId));
        const firstDocuments = byExternalId(first.documents);
        const secondDocuments = byExternalId(second.documents);
        expect(secondDocuments).toEqual(firstDocuments);
        expect(firstDocuments.map((document) => document.externalId)).toEqual([
          "+14085550123:2024-03-08",
          "cloud-group-chat:2024-03-08",
          expect.stringMatching(/^cloud-group-chat:2024-03-08\/att\//),
        ]);
        expect([...(first.presentExternalIds ?? [])].sort()).toEqual(
          firstDocuments.map((document) => document.externalId),
        );
        expect([...(second.presentExternalIds ?? [])].sort()).toEqual(
          [...(first.presentExternalIds ?? [])].sort(),
        );
        expect(second.cursor).not.toEqual(first.cursor);
      } finally {
        replicaSource.dispose();
      }
    } finally {
      firstSource.dispose();
      replicaDb.close();
      await replicaProvider.disconnect();
    }
  });

  test("different days produce different documents", async () => {
    insertMessage(testDb, 1, 1, { text: "Day 1", handleId: 1, date: DATE_2024_03_08_10AM });
    insertMessage(testDb, 2, 1, { text: "Day 2", handleId: 1, date: DATE_2024_03_09_10AM });

    const result = await source.sync(null);
    expect(result.documents).toHaveLength(2);
    expect(result.documents.some((d) => d.externalId.includes("2024-03-08"))).toBe(true);
    expect(result.documents.some((d) => d.externalId.includes("2024-03-09"))).toBe(true);
  });

  test("incremental sync only returns new messages", async () => {
    insertMessage(testDb, 1, 1, { text: "Old msg", handleId: 1, date: DATE_2024_03_08_10AM });

    const r1 = await source.sync(null);
    expect(r1.documents).toHaveLength(1);

    // No new messages
    const r2 = await source.sync(r1.cursor);
    expect(r2.documents).toHaveLength(0);

    // Add a new message
    insertMessage(testDb, 2, 1, { text: "New msg", handleId: 1, date: DATE_2024_03_09_10AM });

    const r3 = await source.sync(r2.cursor);
    expect(r3.documents).toHaveLength(1);
    expect(r3.documents[0].content).toContain("New msg");
  });

  test("incremental sync re-emits full day document with new messages", async () => {
    insertMessage(testDb, 1, 1, { text: "First", handleId: 1, date: DATE_2024_03_08_10AM });

    const r1 = await source.sync(null);
    expect(r1.documents).toHaveLength(1);

    // Add second message on same day
    insertMessage(testDb, 2, 1, { text: "Second", handleId: 1, date: DATE_2024_03_08_11AM });

    const r2 = await source.sync(r1.cursor);
    expect(r2.documents).toHaveLength(1);
    // The document should contain BOTH messages
    expect(r2.documents[0].content).toContain("First");
    expect(r2.documents[0].content).toContain("Second");
  });

  async function removeChatFixtureForReplacement(path: string): Promise<void> {
    if (process.platform === "win32") {
      // Windows refuses replacement while SQLite retains its reader. Verify
      // the refused operation preserves that reader and all original rows,
      // then release ownership before exercising replacement/recovery.
      const retained = provider.getIMessageDb();
      expect(retained).not.toBeNull();
      const rows = retained!.prepare("SELECT ROWID, text FROM message ORDER BY ROWID").all();
      let refusal: unknown;
      try {
        rmSync(path, { force: true });
      } catch (error) {
        refusal = error;
      }
      expect(refusal).toMatchObject({ code: expect.stringMatching(/^(?:EPERM|EBUSY|EACCES)$/) });
      expect(retained!.open).toBe(true);
      expect(retained!.prepare("SELECT ROWID, text FROM message ORDER BY ROWID").all()).toEqual(
        rows,
      );
      await provider.disconnect();
      expect(retained!.open).toBe(false);
    }
    rmSync(path, { force: true });
  }

  test("re-bootstraps when chat.db is rebuilt and ROWIDs regress", async () => {
    const dbPath = join(tmpDir, "chat.db");
    insertMessage(testDb, 5, 1, {
      text: "Before rebuild",
      handleId: 1,
      date: DATE_2024_03_08_10AM,
    });

    const first = await source.sync(null);
    expect((first.cursor as { lastRowId: number }).lastRowId).toBe(5);

    testDb.close();
    await removeChatFixtureForReplacement(dbPath);
    testDb = createTestDb(dbPath);
    insertHandle(testDb, 1, "+14085550123");
    insertHandle(testDb, 2, "friend@example.com");
    insertChat(testDb, 1, "+14085550123", { style: 43, handleIds: [1] });
    insertChat(testDb, 2, "chat-group-1", {
      style: 45,
      displayName: "Family",
      handleIds: [1, 2],
    });
    insertMessage(testDb, 1, 1, {
      text: "After rebuild",
      handleId: 1,
      date: DATE_2024_03_09_10AM,
    });

    const second = await source.sync(first.cursor);
    expect(second.documents).toHaveLength(1);
    expect(second.documents[0].content).toContain("After rebuild");
    expect((second.cursor as { lastRowId: number }).lastRowId).toBe(1);
  });

  test("re-probes optional message columns when chat.db is replaced", async () => {
    const dbPath = join(tmpDir, "chat.db");
    insertMessage(testDb, 5, 1, {
      text: "Before schema swap",
      handleId: 1,
      date: DATE_2024_03_08_10AM,
    });

    const first = await source.sync(null);
    expect((first.cursor as { lastRowId: number }).lastRowId).toBe(5);

    testDb.close();
    await removeChatFixtureForReplacement(dbPath);
    testDb = createTestDb(dbPath);
    insertHandle(testDb, 1, "+14085550123");
    insertChat(testDb, 1, "+14085550123", { style: 43, handleIds: [1] });
    insertMessage(testDb, 1, 1, {
      text: "After schema swap",
      handleId: 1,
      date: DATE_2024_03_09_10AM,
    });
    testDb.prepare("ALTER TABLE message DROP COLUMN cache_has_attachments").run();

    const second = await source.sync(first.cursor);
    expect(second.documents).toHaveLength(1);
    expect(second.documents[0].content).toContain("After schema swap");
  });

  test("renders from_me messages as 'You'", async () => {
    insertMessage(testDb, 1, 1, { text: "Sent by me", isFromMe: true, date: DATE_2024_03_08_10AM });

    const result = await source.sync(null);
    expect(result.documents[0].content).toContain("You: Sent by me");
  });

  test("renders attachments as placeholders", async () => {
    insertMessage(testDb, 1, 1, {
      text: null,
      handleId: 1,
      date: DATE_2024_03_08_10AM,
      hasAttachments: true,
    });
    insertAttachment(testDb, 1, 1, {
      filename: "~/Library/Messages/Attachments/photo.jpg",
      mimeType: "image/jpeg",
      transferName: "IMG_001.jpg",
    });

    const result = await source.sync(null);
    expect(result.documents).toHaveLength(1);
    expect(result.documents[0].content).toContain("[Image: IMG_001.jpg]");
  });

  test("uses attachment join rows even when cache_has_attachments is false", async () => {
    insertMessage(testDb, 1, 1, {
      text: "Cache flag drift",
      handleId: 1,
      date: DATE_2024_03_08_10AM,
      hasAttachments: false,
    });
    insertAttachment(testDb, 1, 1, {
      filename: "~/Library/Messages/Attachments/photo.jpg",
      mimeType: "image/jpeg",
      transferName: "IMG_002.jpg",
    });

    const result = await source.sync(null);
    expect(result.documents).toHaveLength(1);
    expect(result.documents[0].content).toContain("[Image: IMG_002.jpg]");
  });

  describe("inline audio transcription", () => {
    /** Write a fake audio clip on disk and insert a chat.db audio attachment pointing at it. */
    function insertAudioMessage(
      audioPath: string,
      type: { mimeType?: string; uti?: string } = { mimeType: "audio/x-caf" },
      text: string | null = null,
    ): void {
      writeFileSync(audioPath, Buffer.from("fake-audio-bytes"));
      insertMessage(testDb, 1, 1, {
        text,
        handleId: 1,
        date: DATE_2024_03_08_10AM,
        hasAttachments: true,
      });
      insertAttachment(testDb, 1, 1, {
        filename: audioPath,
        ...type,
        transferName: "Audio Message.caf",
        totalBytes: 16,
      });
    }

    test("transcribes an audio message Messages stored with a UTI and no MIME type", async () => {
      const audioPath = join(tmpDir, "clip.caf");
      insertAudioMessage(audioPath, { uti: "com.apple.coreaudio-format" });

      const transcribeAudio = vi.fn(async () => ({ text: "Back by six", durationSec: 7 }));
      const src = createSource(provider, {
        sourceId: "apple-imessage:test@icloud.com",
        providerId: "apple:test@icloud.com",
        transcribeAudio,
        configDir: tmpDir,
      });

      const result = await src.sync(null);
      expect(transcribeAudio).toHaveBeenCalledWith(
        expect.any(Uint8Array),
        "audio/x-caf",
        expect.anything(),
      );
      expect(result.documents[0].content).toContain("[Audio, 0:07]: Back by six");
    });

    test("marks a voice clip Messages stored with a placeholder for text as transcribed", async () => {
      const audioPath = join(tmpDir, "clip.caf");
      insertAudioMessage(audioPath, { mimeType: "audio/x-caf" }, "\uFFFC");
      const src = createSource(provider, {
        sourceId: "apple-imessage:test@icloud.com",
        providerId: "apple:test@icloud.com",
        transcribeAudio: async () => ({ text: "Back by six", durationSec: 7 }),
        configDir: tmpDir,
      });

      const [doc] = (await src.sync(null)).documents;
      expect(doc.content).not.toContain("\uFFFC");
      expect(doc.items?.items.map((item) => item.transcribed)).toEqual([true]);
      src.dispose();
    });

    test("transcribes a voice clip and renders it inline in the conversation", async () => {
      const audioPath = join(tmpDir, "clip.caf");
      insertAudioMessage(audioPath);

      const transcribeAudio = vi.fn(async () => ({ text: "Running ten late", durationSec: 42 }));
      const src = createSource(provider, {
        sourceId: "apple-imessage:test@icloud.com",
        providerId: "apple:test@icloud.com",
        transcribeAudio,
        configDir: tmpDir,
      });

      const result = await src.sync(null);
      expect(transcribeAudio).toHaveBeenCalledOnce();
      expect(transcribeAudio).toHaveBeenCalledWith(expect.any(Uint8Array), "audio/x-caf", {
        context: expect.objectContaining({
          purpose: "source-audio",
          speaker: { identifiers: [{ kind: "phone", value: "+14085550123" }] },
          conversation: { sourceId: src.id, threadId: "+14085550123" },
        }),
      });
      expect(result.documents[0].metadata.extra?.conversationId).toBe("+14085550123");
      expect(result.documents[0].content).toContain("[Audio, 0:42]: Running ten late");
      src.dispose();
    });

    test("self-authored audio selects self while preserving conversation participants", async () => {
      const audioPath = join(tmpDir, "self-clip.caf");
      insertAudioMessage(audioPath);
      testDb.prepare("UPDATE message SET is_from_me = 1 WHERE ROWID = 1").run();
      const transcribeAudio = vi.fn(async () => ({ text: "captured speech" }));
      const src = createSource(provider, {
        sourceId: "apple-imessage:fixture@example.org",
        providerId: "apple:fixture@example.org",
        transcribeAudio,
        configDir: tmpDir,
      });
      await src.sync(null);
      expect(transcribeAudio).toHaveBeenCalledWith(expect.any(Uint8Array), "audio/x-caf", {
        context: expect.objectContaining({
          speaker: { isSelf: true },
          conversation: { sourceId: src.id, threadId: "+14085550123" },
          participants: [
            { isSelf: true },
            { identifiers: [{ kind: "phone", value: "+14085550123" }] },
          ],
        }),
      });
      src.dispose();
    });

    test("keeps the placeholder when no transcriber is wired (STT off)", async () => {
      const audioPath = join(tmpDir, "clip.caf");
      insertAudioMessage(audioPath);

      const result = await source.sync(null);
      expect(result.documents[0].content).toContain("[Audio: Audio Message.caf]");
    });

    test("a second sync reuses the persisted transcript and does not re-transcribe", async () => {
      const audioPath = join(tmpDir, "clip.caf");
      insertAudioMessage(audioPath);

      const transcribeAudio = vi.fn(async () => ({ text: "cached words", durationSec: 10 }));

      // First instance transcribes and persists to the sidecar under tmpDir.
      const first = createSource(provider, {
        sourceId: "apple-imessage:test@icloud.com",
        providerId: "apple:test@icloud.com",
        transcribeAudio,
        configDir: tmpDir,
      });
      const firstResult = await first.sync(null);
      expect(transcribeAudio).toHaveBeenCalledTimes(1);
      expect(firstResult.documents[0].content).toContain("[Audio, 0:10]: cached words");
      first.dispose();

      // A fresh instance sharing the same configDir hits the sidecar — no
      // second transcriber call, same rendered transcript.
      const second = createSource(provider, {
        sourceId: "apple-imessage:test@icloud.com",
        providerId: "apple:test@icloud.com",
        transcribeAudio,
        configDir: tmpDir,
      });
      const secondResult = await second.sync(null);
      expect(transcribeAudio).toHaveBeenCalledTimes(1); // not called again
      expect(secondResult.documents[0].content).toContain("[Audio, 0:10]: cached words");
      second.dispose();
    });

    test("a clip no transcriber can run says so, is reported, and is retried once due", async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date("2026-02-01T12:00:00Z"));
      const audioPath = join(tmpDir, "clip.caf");
      insertAudioMessage(audioPath);
      const transcribeAudio = vi.fn<() => Promise<{ text: string; durationSec: number } | null>>(
        async () => null,
      );
      const src = createSource(provider, {
        sourceId: "apple-imessage:test@icloud.com",
        providerId: "apple:test@icloud.com",
        transcribeAudio,
        configDir: tmpDir,
      });
      try {
        const first = await src.sync(null);
        expect(transcribeAudio).toHaveBeenCalledTimes(1);
        expect(first.documents[0].content).toContain(
          "[Audio: Audio Message.caf — no transcriber available]",
        );
        expect(first.issues).toEqual([
          expect.objectContaining({
            code: "transcription-awaiting",
            count: 1,
            severity: "warning",
            message: "1 voice clip waiting for a transcriber",
            remediation: expect.objectContaining({
              summary: "No transcriber is currently available",
            }),
          }),
        ]);

        // Nothing changed and the clip is not due: no attempt, no document.
        const quiet = await src.sync(first.cursor);
        expect(transcribeAudio).toHaveBeenCalledTimes(1);
        expect(quiet.documents).toHaveLength(0);
        expect(quiet.issues).toHaveLength(1);

        // Once due, the day is re-rendered with no new message and the
        // assigned transcriber settles the clip; the report clears.
        transcribeAudio.mockResolvedValue({ text: "found it", durationSec: 4 });
        vi.setSystemTime(new Date("2026-02-01T12:00:30Z"));
        const retried = await src.sync(quiet.cursor);
        expect(transcribeAudio).toHaveBeenCalledTimes(2);
        expect(retried.documents).toHaveLength(1);
        expect(retried.documents[0].content).toContain("[Audio, 0:04]: found it");
        expect(retried.issues).toEqual([]);

        const settled = await src.sync(retried.cursor);
        expect(settled.documents).toHaveLength(0);
        expect(transcribeAudio).toHaveBeenCalledTimes(2);
      } finally {
        src.dispose();
        vi.useRealTimers();
      }
    });

    test("a pending voice clip resumes its saved retry after restart with the same model assignment", async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date("2026-02-01T12:00:00Z"));
      insertAudioMessage(join(tmpDir, "clip.caf"));
      const assignment = { modelKey: "local:fixture-whisper" };
      const attemptedModelKeys: string[] = [];
      let runtimeAvailable = false;
      const transcribeAudio = vi.fn<AudioTranscribeFn>(async () => {
        attemptedModelKeys.push(assignment.modelKey);
        return runtimeAvailable ? { text: "recovered voice clip", durationSec: 4 } : null;
      });
      const options = {
        sourceId: "apple-imessage:voice@example.com",
        providerId: "apple:voice@example.com",
        transcribeAudio,
        configDir: tmpDir,
      };
      let current = createSource(provider, options);
      try {
        const initial = await current.sync(null);
        expect(initial.documents).toHaveLength(1);
        const externalId = initial.documents[0].externalId;
        expect(initial.documents[0].content).toContain("no transcriber available");
        expect(initial.issues).toEqual([
          expect.objectContaining({ code: "transcription-awaiting", count: 1 }),
        ]);
        const savedCursor: AppleIMessageSyncCursor = JSON.parse(JSON.stringify(initial.cursor));
        current.dispose();

        // Reopen the real SQLite sidecar and serialized checkpoint, as an
        // upgraded collector does. The assigned model and callback stay fixed.
        current = createSource(provider, options);
        runtimeAvailable = true;
        vi.setSystemTime(new Date("2026-02-01T12:00:10Z"));
        const beforeDue = await current.sync(savedCursor);
        expect(beforeDue.documents).toHaveLength(0);
        expect(beforeDue.issues).toEqual([
          expect.objectContaining({ code: "transcription-awaiting", count: 1 }),
        ]);
        expect(transcribeAudio).toHaveBeenCalledTimes(1);

        vi.setSystemTime(new Date("2026-02-01T12:00:30Z"));
        const recovered = await current.sync(beforeDue.cursor);
        expect(recovered.documents).toHaveLength(1);
        expect(recovered.documents[0].externalId).toBe(externalId);
        expect(recovered.documents[0].content).toContain("[Audio, 0:04]: recovered voice clip");
        expect(recovered.issues).toEqual([]);
        expect(attemptedModelKeys).toEqual([assignment.modelKey, assignment.modelKey]);

        const settled = await current.sync(recovered.cursor);
        expect(settled.documents).toHaveLength(0);
        expect(settled.issues).toEqual([]);
        expect(transcribeAudio).toHaveBeenCalledTimes(2);
      } finally {
        current.dispose();
        vi.useRealTimers();
      }
    });

    test("a transcriber outage completes the page and the clip waits for its retry", async () => {
      const audioPath = join(tmpDir, "clip.caf");
      insertAudioMessage(audioPath);
      const transcribeAudio = vi.fn(async () => {
        throw new SyncError("transient", "transcription backend unavailable");
      });
      const src = createSource(provider, {
        sourceId: "apple-imessage:test@icloud.com",
        providerId: "apple:test@icloud.com",
        transcribeAudio,
        configDir: tmpDir,
      });
      try {
        const result = await src.sync(null);
        expect(result.documents[0].content).toContain(
          "[Audio: Audio Message.caf — awaiting transcription]",
        );
        expect(result.issues).toEqual([
          expect.objectContaining({
            count: 1,
            severity: "info",
            message: "1 voice clip awaiting transcription",
          }),
        ]);
        // Under backoff, a re-render of the day does not try the clip again.
        insertMessage(testDb, 2, 1, {
          text: "later that day",
          handleId: 1,
          date: DATE_2024_03_08_11AM,
        });
        const again = await src.sync(result.cursor);
        expect(transcribeAudio).toHaveBeenCalledTimes(1);
        expect(again.documents[0].content).toContain(
          "[Audio: Audio Message.caf — awaiting transcription]",
        );
      } finally {
        src.dispose();
      }
    });

    test("a clip that decodes to no audio is not sent again until its file changes or a resync", async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date("2026-02-01T12:00:00Z"));
      const audioPath = join(tmpDir, "clip.caf");
      insertAudioMessage(audioPath);
      const transcribeAudio = vi.fn<AudioTranscribeFn>(async () => {
        throw new AudioUnreadableError();
      });
      const src = createSource(provider, {
        sourceId: "apple-imessage:test@icloud.com",
        providerId: "apple:test@icloud.com",
        transcribeAudio,
        configDir: tmpDir,
      });
      try {
        const first = await src.sync(null);
        expect(transcribeAudio).toHaveBeenCalledTimes(1);
        expect(first.documents[0].content).toContain(
          "[Audio: Audio Message.caf — audio could not be decoded]",
        );
        expect(first.issues).toEqual([
          expect.objectContaining({
            code: "transcription-audio-unreadable",
            count: 1,
            message: "1 voice clip could not be transcribed: the audio could not be decoded",
          }),
        ]);

        // Past every backoff step, and with its day re-rendered by a new
        // message, the clip is not sent again.
        vi.setSystemTime(new Date("2026-02-03T12:00:00Z"));
        insertMessage(testDb, 2, 1, {
          text: "later that day",
          handleId: 1,
          date: DATE_2024_03_08_11AM,
        });
        const later = await src.sync(first.cursor);
        expect(transcribeAudio).toHaveBeenCalledTimes(1);
        expect(later.documents[0].content).toContain("audio could not be decoded");
        expect(later.issues).toEqual([
          expect.objectContaining({ code: "transcription-audio-unreadable" }),
        ]);

        // A changed file is another clip, and is sent.
        transcribeAudio.mockResolvedValue({ text: "readable now", durationSec: 3 });
        utimesSync(audioPath, new Date("2026-02-03T12:00:00Z"), new Date("2026-02-03T12:00:00Z"));
        insertMessage(testDb, 3, 1, {
          text: "one more",
          handleId: 1,
          date: DATE_2024_03_08_11AM,
        });
        const changed = await src.sync(later.cursor);
        expect(transcribeAudio).toHaveBeenCalledTimes(2);
        expect(changed.documents[0].content).toContain("[Audio, 0:03]: readable now");
        expect(changed.issues).toEqual([]);
      } finally {
        src.dispose();
        vi.useRealTimers();
      }
    });

    test("an empty clip is not sent, says it is not downloaded, and is sent once its bytes arrive", async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date("2026-02-01T12:00:00Z"));
      const audioPath = join(tmpDir, "clip.caf");
      insertAudioMessage(audioPath);
      writeFileSync(audioPath, Buffer.alloc(0));
      const transcribeAudio = vi.fn<AudioTranscribeFn>(async () => ({
        text: "arrived at last",
        durationSec: 5,
      }));
      const src = createSource(provider, {
        sourceId: "apple-imessage:test@icloud.com",
        providerId: "apple:test@icloud.com",
        transcribeAudio,
        configDir: tmpDir,
      });
      try {
        const first = await src.sync(null);
        expect(transcribeAudio).not.toHaveBeenCalled();
        expect(first.documents[0].content).toContain(
          "[Audio: Audio Message.caf — audio not downloaded on this device]",
        );
        // Not "waiting for a transcriber", and not a backlog at all.
        expect(first.issues).toEqual([]);

        // Once due, the day is looked at again; still empty, still not sent.
        vi.setSystemTime(new Date("2026-02-01T12:00:30Z"));
        const due = await src.sync(first.cursor);
        expect(due.documents).toHaveLength(1);
        expect(transcribeAudio).not.toHaveBeenCalled();
        expect(due.documents[0].content).toContain("audio not downloaded on this device");

        // The bytes arrive; the next render of the day sends the clip
        // without waiting out the backoff.
        writeFileSync(audioPath, Buffer.from("fake-audio-bytes"));
        insertMessage(testDb, 2, 1, {
          text: "later that day",
          handleId: 1,
          date: DATE_2024_03_08_11AM,
        });
        const arrived = await src.sync(due.cursor);
        expect(transcribeAudio).toHaveBeenCalledTimes(1);
        expect(arrived.documents[0].content).toContain("[Audio, 0:05]: arrived at last");
        expect(arrived.issues).toEqual([]);
      } finally {
        src.dispose();
        vi.useRealTimers();
      }
    });

    test("a clip over the gateway's size cap is not sent and is reported as too large", async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date("2026-02-01T12:00:00Z"));
      const audioPath = join(tmpDir, "clip.caf");
      insertAudioMessage(audioPath);
      truncateSync(audioPath, MAX_TRANSCRIBE_AUDIO_BYTES + 1);
      const transcribeAudio = vi.fn<AudioTranscribeFn>(async () => ({ text: "never" }));
      const src = createSource(provider, {
        sourceId: "apple-imessage:test@icloud.com",
        providerId: "apple:test@icloud.com",
        transcribeAudio,
        configDir: tmpDir,
      });
      try {
        const first = await src.sync(null);
        expect(transcribeAudio).not.toHaveBeenCalled();
        expect(first.documents[0].content).toContain(
          "[Audio: Audio Message.caf — audio too large to transcribe]",
        );
        expect(first.issues).toEqual([
          expect.objectContaining({
            code: "transcription-audio-too-large",
            count: 1,
            severity: "warning",
          }),
        ]);

        // Days later, with its day re-rendered, it is still not sent.
        vi.setSystemTime(new Date("2026-02-03T12:00:00Z"));
        insertMessage(testDb, 2, 1, {
          text: "later that day",
          handleId: 1,
          date: DATE_2024_03_08_11AM,
        });
        const later = await src.sync(first.cursor);
        expect(transcribeAudio).not.toHaveBeenCalled();
        expect(later.documents[0].content).toContain("audio too large to transcribe");
        expect(later.issues).toEqual([
          expect.objectContaining({ code: "transcription-audio-too-large" }),
        ]);
      } finally {
        src.dispose();
        vi.useRealTimers();
      }
    });

    test("a clip the gateway refuses as too large is recorded so, not as waiting for a transcriber", async () => {
      const audioPath = join(tmpDir, "clip.caf");
      insertAudioMessage(audioPath);
      const transcribeAudio = vi.fn<AudioTranscribeFn>(async () => {
        throw new AudioRejectedError("too-large", "too large");
      });
      const src = createSource(provider, {
        sourceId: "apple-imessage:test@icloud.com",
        providerId: "apple:test@icloud.com",
        transcribeAudio,
        configDir: tmpDir,
      });
      try {
        const first = await src.sync(null);
        expect(first.documents[0].content).toContain("audio too large to transcribe");
        expect(first.issues).toEqual([
          expect.objectContaining({ code: "transcription-audio-too-large" }),
        ]);
        insertMessage(testDb, 2, 1, {
          text: "later that day",
          handleId: 1,
          date: DATE_2024_03_08_11AM,
        });
        await src.sync(first.cursor);
        expect(transcribeAudio).toHaveBeenCalledTimes(1);
      } finally {
        src.dispose();
      }
    });

    test("a request the gateway refused as malformed awaits a retry, not a transcriber", async () => {
      const audioPath = join(tmpDir, "clip.caf");
      insertAudioMessage(audioPath);
      const transcribeAudio = vi.fn<AudioTranscribeFn>(async () => {
        throw new AudioRejectedError("refused", "the gateway refused the audio (400)");
      });
      const src = createSource(provider, {
        sourceId: "apple-imessage:test@icloud.com",
        providerId: "apple:test@icloud.com",
        transcribeAudio,
        configDir: tmpDir,
      });
      try {
        const result = await src.sync(null);
        expect(result.documents[0].content).toContain(
          "[Audio: Audio Message.caf — awaiting transcription]",
        );
        expect(result.issues).toEqual([
          expect.objectContaining({ code: "transcription-awaiting", severity: "info" }),
        ]);
      } finally {
        src.dispose();
      }
    });

    test("a resync sends a clip found unreadable again", async () => {
      const audioPath = join(tmpDir, "clip.caf");
      insertAudioMessage(audioPath);
      const transcribeAudio = vi.fn<AudioTranscribeFn>(async () => {
        throw new AudioUnreadableError();
      });
      const src = createSource(provider, {
        sourceId: "apple-imessage:test@icloud.com",
        providerId: "apple:test@icloud.com",
        transcribeAudio,
        configDir: tmpDir,
      });
      try {
        await src.sync(null);
        expect(transcribeAudio).toHaveBeenCalledTimes(1);
        transcribeAudio.mockResolvedValue({ text: "decoder improved", durationSec: 2 });
        const resynced = await src.sync(null);
        expect(transcribeAudio).toHaveBeenCalledTimes(2);
        expect(resynced.documents[0].content).toContain("[Audio, 0:02]: decoder improved");
      } finally {
        src.dispose();
      }
    });

    test("a due clip whose chat is gone, or that left its day, stops being reported", async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date("2026-02-01T12:00:00Z"));
      const audioPath = join(tmpDir, "clip.caf");
      insertAudioMessage(audioPath);
      insertMessage(testDb, 2, 1, {
        text: "later that day",
        handleId: 1,
        date: DATE_2024_03_08_11AM,
      });
      const transcribeAudio = vi.fn(async () => null);
      const src = createSource(provider, {
        sourceId: "apple-imessage:test@icloud.com",
        providerId: "apple:test@icloud.com",
        transcribeAudio,
        configDir: tmpDir,
      });
      try {
        const first = await src.sync(null);
        expect(first.issues).toHaveLength(1);

        // The clip leaves the chat while its day stays: the re-rendered day
        // has no clip left to retry, so the report clears.
        testDb.prepare("DELETE FROM message_attachment_join WHERE message_id = 1").run();
        testDb.prepare("DELETE FROM attachment").run();
        testDb.prepare("DELETE FROM message WHERE ROWID = 1").run();
        testDb.prepare("DELETE FROM chat_message_join WHERE message_id = 1").run();
        const clipGone = await src.sync(first.cursor);
        expect(clipGone.documents).toHaveLength(1);
        expect(clipGone.documents[0].content).not.toContain("Audio");
        expect(clipGone.issues).toEqual([]);
        expect(transcribeAudio).toHaveBeenCalledTimes(1);
      } finally {
        src.dispose();
      }

      // A fresh clip that fails, then the whole chat gone: once the clip is
      // due, the day it named is no longer in the snapshot and is forgotten.
      insertAudioMessage(join(tmpDir, "clip-2.caf"));
      const again = createSource(provider, {
        sourceId: "apple-imessage:test@icloud.com",
        providerId: "apple:test@icloud.com",
        transcribeAudio,
        configDir: tmpDir,
      });
      try {
        const failed = await again.sync(null);
        expect(failed.issues).toHaveLength(1);
        expect(transcribeAudio).toHaveBeenCalledTimes(2);
        testDb.prepare("DELETE FROM message_attachment_join").run();
        testDb.prepare("DELETE FROM attachment").run();
        testDb.prepare("DELETE FROM message").run();
        testDb.prepare("DELETE FROM chat_message_join").run();
        vi.setSystemTime(new Date("2026-02-01T12:00:30Z"));
        const chatGone = await again.sync(failed.cursor);
        expect(chatGone.documents).toHaveLength(0);
        expect(chatGone.issues).toEqual([]);
        expect(transcribeAudio).toHaveBeenCalledTimes(2);
      } finally {
        again.dispose();
      }
    });

    test("a clip not downloaded on this device says so and is not scheduled", async () => {
      const transcribeAudio = vi.fn(async () => ({ text: "never", durationSec: 1 }));
      insertMessage(testDb, 1, 1, {
        text: null,
        handleId: 1,
        date: DATE_2024_03_08_10AM,
        hasAttachments: true,
      });
      insertAttachment(testDb, 1, 1, {
        filename: join(tmpDir, "not-here.caf"),
        mimeType: "audio/x-caf",
        transferName: "Audio Message.caf",
        totalBytes: 16,
      });
      const src = createSource(provider, {
        sourceId: "apple-imessage:test@icloud.com",
        providerId: "apple:test@icloud.com",
        transcribeAudio,
        configDir: tmpDir,
      });
      try {
        const result = await src.sync(null);
        expect(transcribeAudio).not.toHaveBeenCalled();
        expect(result.documents[0].content).toContain(
          "[Audio: Audio Message.caf — audio not downloaded on this device]",
        );
        expect(result.issues).toEqual([]);
      } finally {
        src.dispose();
      }
    });

    test("audio is not emitted as an attachment child-doc (handled inline only)", async () => {
      const audioPath = join(tmpDir, "clip.caf");
      insertAudioMessage(audioPath);

      const transcribeAudio = vi.fn(async () => ({ text: "spoken", durationSec: 5 }));
      // Even with attachment extraction enabled and an extractor wired, audio
      // must not produce a child doc — its types are kept out of the allow-list
      // for a conversation source.
      const extractAttachment: AttachmentExtractFn = vi.fn(async () => ({
        text: "should not run for audio",
        truncated: false,
      }));
      const src = createSource(provider, {
        sourceId: "apple-imessage:test@icloud.com",
        providerId: "apple:test@icloud.com",
        attachmentConfig: resolveAttachmentConfig(undefined, { defaultEnabled: true }),
        extractAttachment,
        transcribeAudio,
        configDir: tmpDir,
      });

      const result = await src.sync(null);
      // Exactly one doc: the conversation. No attachment child doc for the audio.
      expect(result.documents).toHaveLength(1);
      expect(result.documents[0].metadata.documentType).toBe("conversation");
      expect(extractAttachment).not.toHaveBeenCalled();
      src.dispose();
    });
  });

  test("renders tapback reactions", async () => {
    insertMessage(testDb, 1, 1, {
      text: "Great news!",
      handleId: 1,
      date: DATE_2024_03_08_10AM,
      guid: "original-guid",
    });
    insertMessage(testDb, 2, 1, {
      text: 'Loved "Great news!"',
      isFromMe: true,
      date: DATE_2024_03_08_11AM,
      associatedMessageGuid: "p:0/original-guid",
      associatedMessageType: 2000,
    });

    const result = await source.sync(null);
    expect(result.documents).toHaveLength(1);
    expect(result.documents[0].content).toContain("Great news!");
    expect(result.documents[0].content).toContain("→ You Loved");
    // Tapback should not be counted as a regular message
    expect(result.documents[0].metadata.extra?.messageCount).toBe(1);
  });

  test("renders emoji tapbacks", async () => {
    insertMessage(testDb, 1, 1, {
      text: "Check this",
      handleId: 1,
      date: DATE_2024_03_08_10AM,
      guid: "orig",
    });
    insertMessage(testDb, 2, 1, {
      text: 'Reacted ❤️ to "Check this"',
      handleId: 2,
      date: DATE_2024_03_08_11AM,
      associatedMessageGuid: "orig",
      associatedMessageType: 2006,
      associatedMessageEmoji: "❤️",
    });

    const result = await source.sync(null);
    expect(result.documents[0].content).toContain("→");
    expect(result.documents[0].content).toContain("❤️");
  });

  test("skips tapback removal messages", async () => {
    insertMessage(testDb, 1, 1, {
      text: "Hello",
      handleId: 1,
      date: DATE_2024_03_08_10AM,
      guid: "g1",
    });
    // Tapback removal (type 3000)
    insertMessage(testDb, 2, 1, {
      text: "",
      isFromMe: true,
      date: DATE_2024_03_08_11AM,
      associatedMessageGuid: "p:0/g1",
      associatedMessageType: 3000,
    });

    const result = await source.sync(null);
    expect(result.documents).toHaveLength(1);
    // Should not render the removal
    expect(result.documents[0].content).not.toContain("→");
  });

  test("tapback removal cancels an earlier tapback on incremental sync", async () => {
    insertMessage(testDb, 1, 1, {
      text: "Decision approved",
      handleId: 1,
      date: DATE_2024_03_08_10AM,
      guid: "decision-guid",
    });
    insertMessage(testDb, 2, 1, {
      text: 'Liked "Decision approved"',
      handleId: 2,
      date: DATE_2024_03_08_11AM,
      associatedMessageGuid: "p:0/decision-guid",
      associatedMessageType: 2001,
    });

    const first = await source.sync(null);
    expect(first.documents[0].content).toContain("→ friend@example.com Liked");

    insertMessage(testDb, 3, 1, {
      text: "",
      handleId: 2,
      date: DATE_2024_03_08_11AM + 1_000_000_000,
      associatedMessageGuid: "p:0/decision-guid",
      associatedMessageType: 3001,
    });

    const second = await source.sync(first.cursor);
    expect(second.documents).toHaveLength(1);
    expect(second.documents[0].content).toContain("Decision approved");
    expect(second.documents[0].content).not.toContain("→");
  });

  test("cross-day tapbacks render on the target message day only", async () => {
    insertMessage(testDb, 1, 1, {
      text: "Friday plan",
      handleId: 1,
      date: DATE_2024_03_08_11AM,
      guid: "friday-plan",
    });
    insertMessage(testDb, 2, 1, {
      text: 'Loved "Friday plan"',
      isFromMe: true,
      date: DATE_2024_03_09_10AM,
      associatedMessageGuid: "p:0/friday-plan",
      associatedMessageType: 2000,
    });

    const result = await source.sync(null);
    expect(result.documents).toHaveLength(1);
    expect(result.documents[0].externalId).toBe("+14085550123:2024-03-08");
    expect(result.documents[0].content).toContain("→ You Loved");
  });

  test("renders system messages in italics", async () => {
    insertMessage(testDb, 1, 2, {
      text: "Alice named the conversation",
      isSystemMessage: true,
      date: DATE_2024_03_08_10AM,
    });

    const result = await source.sync(null);
    expect(result.documents[0].content).toContain("_Alice named the conversation_");
  });

  test("group chat shows display name", async () => {
    insertMessage(testDb, 1, 2, { text: "Hey everyone", handleId: 2, date: DATE_2024_03_08_10AM });

    const result = await source.sync(null);
    expect(result.documents[0].title).toContain("Family");
    expect(result.documents[0].content).toContain("**Group:** Family");
    expect(result.documents[0].metadata.extra?.isGroup).toBe(true);
  });

  test("group chat deep link opens the existing conversation at the day's message", async () => {
    // A roster-addressed link would start a new message; the message guid
    // read from chat.db opens the group itself.
    insertHandle(testDb, 20, "+14085550123");
    insertHandle(testDb, 21, "maya.reeves@example.com");
    insertChat(testDb, 20, "northstar-group", {
      style: 43,
      displayName: "Project Northstar",
      handleIds: [20, 21],
    });
    insertMessage(testDb, 200, 20, {
      text: "Kickoff tomorrow",
      handleId: 20,
      date: DATE_2024_03_08_10AM + 3_000_000_000,
    });

    const result = await source.sync(null);
    const group = result.documents.find((d) => d.title.includes("Project Northstar"));
    expect(group).toBeDefined();
    expect(group!.metadata.sourceUrl).toBe("messages://open?message-guid=msg-200");
  });

  test("group chat people metadata includes silent roster members", async () => {
    insertHandle(testDb, 30, "sarah.mendez@example.com");
    insertHandle(testDb, 31, "jamie.lopez@example.com");
    insertChat(testDb, 30, "quiet-roster-group", {
      style: 43,
      displayName: "planning sync",
      handleIds: [30, 31],
    });
    insertMessage(testDb, 300, 30, {
      text: "Only one person spoke",
      handleId: 30,
      date: DATE_2024_03_08_10AM + 4_000_000_000,
    });

    const result = await source.sync(null);
    const group = result.documents.find((d) => d.title.includes("planning sync"));
    expect(group).toBeDefined();
    expect(group!.metadata.extra?.participantHandles).toEqual([
      "jamie.lopez@example.com",
      "sarah.mendez@example.com",
    ]);
    const people = group!.metadata.people ?? [];
    expect(people.some((p) => p.emails?.includes("jamie.lopez@example.com"))).toBe(true);
    expect(people.some((p) => p.emails?.includes("sarah.mendez@example.com"))).toBe(true);
  });

  test("isGroup is derived from handle_count, not chat.style (regression for inverted-style macOS)", async () => {
    // Reproduces apple-imessage-chat-style-mapping-inverted: macOS 25.3
    // chat.db ships with style=45 meaning 1-on-1 (opposite of historical
    // documentation). Build two chats whose `style` lies but whose
    // chat_handle_join sizes are honest.
    insertHandle(testDb, 10, "+14085550167");
    insertHandle(testDb, 11, "alice@icloud.com");
    insertHandle(testDb, 12, "friend@example.com");
    // Style=45 but only one handle → must be a 1-on-1 (the user's
    // observed reality on macOS 25.3).
    insertChat(testDb, 10, "+14085550167", { style: 45, handleIds: [10] });
    // Style=43 but multiple handles → must be a group (the inverse case).
    insertChat(testDb, 11, "lab-group", {
      style: 43,
      displayName: "Lab",
      handleIds: [11, 12],
    });
    insertMessage(testDb, 100, 10, {
      text: "Hi",
      handleId: 10,
      date: DATE_2024_03_08_10AM + 1_000_000_000,
    });
    insertMessage(testDb, 101, 11, {
      text: "Group hi",
      handleId: 11,
      date: DATE_2024_03_08_10AM + 2_000_000_000,
    });

    const result = await source.sync(null);
    const oneOnOne = result.documents.find((d) => d.title.includes("+14085550167"));
    const group = result.documents.find((d) => d.title.includes("Lab"));
    expect(oneOnOne).toBeDefined();
    expect(group).toBeDefined();
    expect(oneOnOne!.metadata.extra?.isGroup).toBe(false);
    expect(group!.metadata.extra?.isGroup).toBe(true);
  });

  test("reports bootstrap progress", async () => {
    insertMessage(testDb, 1, 1, { text: "Msg", handleId: 1, date: DATE_2024_03_08_10AM });

    const result = await source.sync(null);
    expect(result.progress?.phase).toBe("bootstrap");
    expect(result.progress?.total).toBe(1);
    // The message-retention setting can prune chat.db without a trace this
    // source can read,
    // so it can never vouch for its own history — every round says so.
    expect(result.progress?.coverage).toBe("unknown");

    // No new messages → no queue, but coverage is still reported.
    const r2 = await source.sync(result.cursor);
    expect(r2.progress?.phase).toBe("incremental");
    expect(r2.progress?.processed).toBe(0);
    expect(r2.progress?.total).toBeUndefined();
    expect(r2.progress?.coverage).toBe("unknown");
  });

  test("reports incremental progress when new messages arrive", async () => {
    insertMessage(testDb, 1, 1, { text: "First", handleId: 1, date: DATE_2024_03_08_10AM });

    const r1 = await source.sync(null);

    // New message after the cursor watermark.
    insertMessage(testDb, 2, 1, {
      text: "Second",
      handleId: 1,
      date: DATE_2024_03_08_10AM + 1_000_000_000,
    });

    const r2 = await source.sync(r1.cursor);
    expect(r2.progress).toBeDefined();
    expect(r2.progress!.phase).toBe("incremental");
    expect(r2.progress!.total).toBe(1);
    expect(r2.progress!.coverage).toBe("unknown");
  });

  describe("progress across the pages of a cycle", () => {
    // PAGE_SIZE is 500 rows as read; seeded in one transaction so each
    // insert does not commit on its own.
    const insertRange = (from: number, to: number) =>
      testDb.transaction(() => {
        for (let i = from; i <= to; i++) {
          insertMessage(testDb, i, 1, {
            text: `m${i}`,
            handleId: 1,
            date: DATE_2024_03_08_10AM + i * 60 * 1_000_000_000,
          });
        }
      })();

    test("processed is the cycle's running count of messages and restarts with the next cycle", async () => {
      insertRange(1, 501);
      // A message in two conversations is two rows as read but one message.
      testDb.prepare("INSERT INTO chat_message_join (chat_id, message_id) VALUES (2, 1)").run();

      const r1 = await source.sync(null);
      expect(r1.hasMore).toBe(true);
      expect(r1.progress).toMatchObject({ phase: "bootstrap", processed: 499, total: 501 });
      const r2 = await source.sync(r1.cursor);
      expect(r2.hasMore).toBe(false);
      expect(r2.progress).toMatchObject({ processed: 501, total: 501 });
      expect(r2.cursor.cycleProcessed).toBeUndefined();

      insertRange(1001, 1501);
      const i1 = await source.sync(r2.cursor);
      expect(i1.progress).toMatchObject({ phase: "incremental", processed: 500, total: 501 });
      const i2 = await source.sync(i1.cursor);
      expect(i2.progress).toMatchObject({ phase: "incremental", processed: 501, total: 501 });
    });

    test("a cursor with a malformed cycleProcessed is accepted and counts from 0", async () => {
      insertRange(1, 501);
      const r1 = await source.sync(null);
      const cursor = { ...r1.cursor, cycleProcessed: "many" };
      expect(validateAppleIMessageSyncCursor(cursor)).not.toBeNull();

      const r2 = await source.sync(cursor);
      expect(r2.progress).toMatchObject({ processed: 1, total: 501 });
    });
  });

  test("handles messages with both text and attributedBody", async () => {
    // When both exist, text column takes precedence
    insertMessage(testDb, 1, 1, {
      text: "Text column",
      attributedBody: buildAttributedBody("Attributed column"),
      handleId: 1,
      date: DATE_2024_03_08_10AM,
    });

    const result = await source.sync(null);
    expect(result.documents[0].content).toContain("Text column");
  });

  test("skips orphaned messages without chat", async () => {
    // Insert message without chat_message_join
    testDb
      .prepare(
        `INSERT INTO message (ROWID, guid, text, date, is_from_me, service, associated_message_type)
       VALUES (99, 'orphan', 'orphaned msg', ?, 0, 'iMessage', 0)`,
      )
      .run(DATE_2024_03_08_10AM);

    const result = await source.sync(null);
    expect(result.documents).toHaveLength(0);
  });

  describe("attachment extraction", () => {
    let attTmpDir: string;
    let mockExtract: ReturnType<typeof vi.fn>;

    beforeEach(() => {
      attTmpDir = mkdtempSync(join(tmpdir(), "imessage-att-"));
    });

    afterEach(() => {
      rmSync(attTmpDir, { recursive: true, force: true });
    });

    function createAttSource(extractFn?: AttachmentExtractFn) {
      return createSource(provider, {
        sourceId: "apple-imessage:test@icloud.com",
        providerId: "apple:test@icloud.com",
        attachmentConfig: resolveAttachmentConfig({ extractAttachments: true }),
        extractAttachment: extractFn,
      });
    }

    test("extracts PDF and creates separate attachment document", async () => {
      const pdfPath = join(attTmpDir, "report.pdf");
      writeFileSync(pdfPath, "fake pdf content");

      insertMessage(testDb, 1, 1, {
        text: "Here's the report",
        handleId: 1,
        date: DATE_2024_03_08_10AM,
        hasAttachments: true,
      });
      insertAttachment(testDb, 1, 1, {
        filename: pdfPath,
        mimeType: "application/pdf",
        transferName: "report.pdf",
        totalBytes: 1024,
      });

      mockExtract = vi.fn(async () => ({ text: "Extracted PDF text", pages: 3, truncated: false }));
      const attSource = createAttSource(mockExtract as AttachmentExtractFn);
      const result = await attSource.sync(null);

      expect(result.documents).toHaveLength(2);
      const convDoc = result.documents.find((d) => d.metadata.documentType === "conversation");
      const attDoc = result.documents.find((d) => d.metadata.documentType === "attachment");

      expect(convDoc).toBeDefined();
      expect(attDoc).toBeDefined();
      expect(attDoc!.title).toBe("report.pdf");
      expect(attDoc!.content).toBe("Extracted PDF text");
      expect(attDoc!.metadata.extra?.parentExternalId).toBe(convDoc!.externalId);
      expect(attDoc!.metadata.extra?.mimeType).toBe("application/pdf");
      expect(attDoc!.metadata.extra?.pages).toBe(3);
    });

    test("dates each attachment by the message that carried it, not by the day", async () => {
      // The parent is a whole day of chat, so its timestamps bound the day and
      // say nothing about when any one file was sent. Two files hours apart
      // must stay hours apart, or nothing downstream can tell which is the
      // later — and therefore the current — piece of evidence.
      const morningPath = join(attTmpDir, "morning.pdf");
      const eveningPath = join(attTmpDir, "evening.pdf");
      writeFileSync(morningPath, "fake pdf content");
      writeFileSync(eveningPath, "other pdf content");

      insertMessage(testDb, 1, 1, {
        text: "First",
        handleId: 1,
        date: DATE_2024_03_08_10AM,
        hasAttachments: true,
      });
      insertAttachment(testDb, 1, 1, {
        filename: morningPath,
        mimeType: "application/pdf",
        transferName: "morning.pdf",
        totalBytes: 1024,
      });
      insertMessage(testDb, 2, 1, {
        text: "Later",
        handleId: 1,
        date: DATE_2024_03_08_11AM,
        hasAttachments: true,
      });
      insertAttachment(testDb, 2, 2, {
        filename: eveningPath,
        mimeType: "application/pdf",
        transferName: "evening.pdf",
        totalBytes: 2048,
      });

      const attSource = createAttSource(
        vi.fn(async () => ({ text: "Extracted text", truncated: false })) as AttachmentExtractFn,
      );
      const result = await attSource.sync(null);
      const atts = result.documents.filter((d) => d.metadata.documentType === "attachment");
      expect(atts).toHaveLength(2);

      const morning = atts.find((d) => d.title === "morning.pdf")!;
      const evening = atts.find((d) => d.title === "evening.pdf")!;
      expect(morning.sourceCreatedAt).toBe("2024-03-08T10:00:00.000Z");
      expect(evening.sourceCreatedAt).toBe("2024-03-08T11:00:00.000Z");
      // Pinned to its own send time, so a later message extending the day
      // cannot rewrite an attachment sent earlier in it.
      expect(evening.sourceUpdatedAt).toBe("2024-03-08T11:00:00.000Z");
      expect(morning.sourceUpdatedAt).toBe("2024-03-08T10:00:00.000Z");
    });

    test("every photo and video is its own document linking to the message that sent it", async () => {
      const photoPath = join(attTmpDir, "IMG_0001.HEIC");
      const clipPath = join(attTmpDir, "IMG_0002.MOV");
      const scanPath = join(attTmpDir, "receipt.png");
      writeFileSync(photoPath, "photo bytes");
      writeFileSync(clipPath, "video bytes");
      writeFileSync(scanPath, "scan bytes");

      insertMessage(testDb, 1, 1, {
        handleId: 1,
        date: DATE_2024_03_08_10AM,
        hasAttachments: true,
        guid: "guid-photo",
      });
      insertAttachment(testDb, 1, 1, {
        filename: photoPath,
        mimeType: "image/heic",
        transferName: "IMG_0001.HEIC",
        totalBytes: 2048,
      });
      insertMessage(testDb, 2, 1, {
        isFromMe: true,
        date: DATE_2024_03_08_11AM,
        hasAttachments: true,
        guid: "guid-video",
      });
      insertAttachment(testDb, 2, 2, {
        filename: clipPath,
        mimeType: "video/quicktime",
        transferName: "IMG_0002.MOV",
        totalBytes: 4096,
      });
      insertAttachment(testDb, 3, 2, {
        filename: scanPath,
        mimeType: "image/png",
        transferName: "receipt.png",
        totalBytes: 512,
      });

      // The photo holds no text, the scan does; the video is never read.
      mockExtract = vi.fn(async (data: Uint8Array) =>
        Buffer.from(data).toString() === "scan bytes"
          ? { text: "Invoice 4417 total 120.00 due 2026-08-30", truncated: false }
          : { text: "", truncated: false, noText: true as const },
      );
      const result = await createAttSource(mockExtract as AttachmentExtractFn).sync(null);

      expect(mockExtract).toHaveBeenCalledTimes(2);
      const parent = result.documents.find((d) => d.metadata.documentType === "conversation")!;
      const children = result.documents.filter((d) => d.metadata.documentType === "attachment");
      expect(children).toHaveLength(3);
      const byTitle = new Map(children.map((d) => [d.title, d]));

      expect(byTitle.get("IMG_0001.HEIC")).toMatchObject({
        content: "Photo sent by +14085550123 on 2024-03-08 at 10:00",
        sourceCreatedAt: "2024-03-08T10:00:00.000Z",
        metadata: { sourceUrl: "messages://open?message-guid=guid-photo", lowSignal: true },
      });
      expect(byTitle.get("IMG_0002.MOV")).toMatchObject({
        content: "Video sent by you to +14085550123 on 2024-03-08 at 11:00",
        sourceCreatedAt: "2024-03-08T11:00:00.000Z",
        metadata: { sourceUrl: "messages://open?message-guid=guid-video", lowSignal: true },
      });
      // The people filter reads participants, so a photo keeps them as such.
      expect(byTitle.get("IMG_0001.HEIC")!.metadata.people).toEqual(
        parent.metadata.people!.filter((person) => person.role === "participant"),
      );
      // Extracted text keeps the text builder, and links to its own message
      // rather than to the day's first one.
      const scan = byTitle.get("receipt.png")!;
      expect(scan.content).toBe("Invoice 4417 total 120.00 due 2026-08-30");
      expect(scan.extractedContentHash).toBe(scan.contentHash);
      expect(scan.metadata.lowSignal).toBeUndefined();
      expect(scan.metadata.sourceUrl).toBe("messages://open?message-guid=guid-video");
      expect(parent.metadata.sourceUrl).toBe("messages://open?message-guid=guid-photo");

      // Every child is named by its marker, by id, and listed in the snapshot.
      const infos = parent.metadata.extra?.attachments as Array<{
        filename: string;
        attachmentId?: string;
      }>;
      for (const child of children) {
        const info = infos.find((i) => i.filename === child.title)!;
        expect(child.externalId).toBe(`${parent.externalId}/att/${info.attachmentId}`);
        expect(result.presentExternalIds).toContain(child.externalId);
      }
      expect(result.presentExternalIds).toHaveLength(4);
    });

    test("same-named photos keep their ids as the day grows", async () => {
      const first = join(attTmpDir, "a", "image.jpg");
      const second = join(attTmpDir, "b", "image.jpg");
      mkdirSync(join(attTmpDir, "a"));
      mkdirSync(join(attTmpDir, "b"));
      writeFileSync(first, "same size");
      writeFileSync(second, "same size");

      insertMessage(testDb, 1, 1, {
        handleId: 1,
        date: DATE_2024_03_08_10AM,
        hasAttachments: true,
      });
      insertAttachment(testDb, 1, 1, {
        filename: first,
        mimeType: "image/jpeg",
        transferName: "image.jpg",
        totalBytes: 9,
        guid: "att-first",
      });
      insertMessage(testDb, 2, 1, {
        handleId: 1,
        date: DATE_2024_03_08_11AM,
        hasAttachments: true,
      });
      insertAttachment(testDb, 2, 2, {
        filename: second,
        mimeType: "image/jpeg",
        transferName: "image.jpg",
        totalBytes: 9,
        guid: "att-second",
      });

      const noText = vi.fn(async () => ({ text: "", truncated: false, noText: true as const }));
      const attSource = createAttSource(noText as AttachmentExtractFn);
      const before = await attSource.sync(null);
      const idsBefore = new Map(
        before.documents
          .filter((d) => d.metadata.documentType === "attachment")
          .map((d) => [d.metadata.sourceUrl, d.externalId]),
      );
      expect(idsBefore.size).toBe(2);
      expect(new Set(idsBefore.values()).size).toBe(2);

      // A later message on the same day adds a video and a third copy.
      const clip = join(attTmpDir, "clip.mp4");
      writeFileSync(clip, "video");
      insertMessage(testDb, 3, 1, {
        handleId: 1,
        date: DATE_2024_03_08_11AM + 60_000_000_000,
        hasAttachments: true,
      });
      insertAttachment(testDb, 3, 3, {
        filename: clip,
        mimeType: "video/mp4",
        transferName: "clip.mp4",
        totalBytes: 5,
      });
      insertAttachment(testDb, 4, 3, {
        filename: second,
        mimeType: "image/jpeg",
        transferName: "image.jpg",
        totalBytes: 9,
        guid: "att-third",
      });

      const after = await attSource.sync(before.cursor);
      const children = after.documents.filter((d) => d.metadata.documentType === "attachment");
      expect(children).toHaveLength(4);
      for (const [url, id] of idsBefore) {
        expect(children.find((d) => d.metadata.sourceUrl === url)?.externalId).toBe(id);
      }
      for (const child of children) expect(after.presentExternalIds).toContain(child.externalId);
    });

    describe("one attachment joined to several messages (a message to oneself)", () => {
      // Messages stores a message sent to one's own number twice, a sent and a
      // received copy, and joins both to the same attachment rows. Each file
      // must still be exactly one child document, under one id, dated and
      // linked by the first copy — the gateway refuses a page that carries
      // two different documents under one id, and would refuse every retry.
      const SELF = "+14085550199";
      const SENT = DATE_2024_03_08_10AM;
      const RECEIVED = DATE_2024_03_08_10AM + 2_000_000_000;

      function insertSelfChat() {
        insertHandle(testDb, 9, SELF);
        insertChat(testDb, 9, SELF, { style: 45, handleIds: [9] });
      }

      /** A sent message and its received copy, both joined to the same attachment rows. */
      function insertSelfMessagePair(
        sentRowId: number,
        files: Array<{ attId: number; path: string; mimeType: string; name: string }>,
        opts: { sent?: number; received?: number } = {},
      ) {
        insertMessage(testDb, sentRowId, 9, {
          text: "Notes for later",
          isFromMe: true,
          date: opts.sent ?? SENT,
          hasAttachments: true,
          guid: `self-sent-${sentRowId}`,
        });
        insertMessage(testDb, sentRowId + 1, 9, {
          text: "Notes for later",
          handleId: 9,
          date: opts.received ?? RECEIVED,
          hasAttachments: true,
          guid: `self-received-${sentRowId}`,
        });
        for (const file of files) {
          insertAttachment(testDb, file.attId, sentRowId, {
            filename: file.path,
            mimeType: file.mimeType,
            transferName: file.name,
            totalBytes: readFileSync(file.path).length,
            guid: `att-guid-${file.attId}`,
          });
          testDb
            .prepare(
              "INSERT INTO message_attachment_join (message_id, attachment_id) VALUES (?, ?)",
            )
            .run(sentRowId + 1, file.attId);
        }
      }

      function writeFile(name: string, body: string): string {
        const path = join(attTmpDir, name);
        writeFileSync(path, body);
        return path;
      }

      /** What the gateway's page contract demands: no id carried twice. */
      function expectOneDocumentPerId(documents: ReadonlyArray<{ externalId: string }>) {
        const ids = documents.map((d) => d.externalId);
        expect(ids.length).toBe(new Set(ids).size);
      }

      /**
       * The snapshot lists exactly the documents written: no child is pruned
       * for being missing from it, and no phantom id is kept.
       */
      function expectSnapshotListsExactlyTheDocuments(result: {
        documents: ReadonlyArray<{ externalId: string }>;
        presentExternalIds?: string[];
      }) {
        expect([...(result.presentExternalIds ?? [])].sort()).toEqual(
          result.documents.map((d) => d.externalId).sort(),
        );
      }

      function textExtractor() {
        return vi.fn((data: Uint8Array) =>
          Promise.resolve({ text: `Read: ${Buffer.from(data).toString()}`, truncated: false }),
        );
      }

      test("five shared Markdown files become five children, one per file", async () => {
        insertSelfChat();
        const files = ["plan", "ideas", "todo", "draft", "log"].map((name, i) => ({
          attId: 20 + i,
          path: writeFile(`${name}.md`, `# ${name} body ${"x".repeat(i)}`),
          mimeType: "text/markdown",
          name: `${name}.md`,
        }));
        insertSelfMessagePair(10, files);

        const extractText = textExtractor();
        const result = await createAttSource(extractText as AttachmentExtractFn).sync(null);

        expectOneDocumentPerId(result.documents);
        const parent = result.documents.find((d) => d.metadata.documentType === "conversation")!;
        const children = result.documents.filter((d) => d.metadata.documentType === "attachment");
        expect(children.map((d) => d.title).sort()).toEqual([
          "draft.md",
          "ideas.md",
          "log.md",
          "plan.md",
          "todo.md",
        ]);
        // Each file is read once, not once per copy.
        expect(extractText).toHaveBeenCalledTimes(5);
        for (const child of children) {
          // Dated and linked by the sent copy, the first to carry it.
          expect(child.sourceCreatedAt).toBe("2024-03-08T10:00:00.000Z");
          expect(child.metadata.sourceUrl).toBe("messages://open?message-guid=self-sent-10");
          expect(child.metadata.extra?.parentExternalId).toBe(parent.externalId);
        }

        // The parent lists each file once, and its markers name the children.
        const infos = parent.metadata.extra?.attachments as Array<{
          filename: string;
          attachmentId?: string;
        }>;
        expect(infos.map((i) => i.filename).sort()).toEqual(children.map((d) => d.title).sort());
        for (const child of children) {
          const info = infos.find((i) => i.filename === child.title)!;
          expect(child.externalId).toBe(`${parent.externalId}/att/${info.attachmentId}`);
        }

        expectSnapshotListsExactlyTheDocuments(result);
      });

      test("a shared photo is one media child, and a same-named distinct file keeps its own id", async () => {
        insertSelfChat();
        // Same name, size and type as the shared photo but a different file,
        // sent later the same day: a genuine tie that must stay a second child.
        const shared = writeFile("IMG_0001.HEIC", "photo-a");
        mkdirSync(join(attTmpDir, "other"));
        const distinct = join(attTmpDir, "other", "IMG_0001.HEIC");
        writeFileSync(distinct, "photo-b");
        insertSelfMessagePair(10, [
          { attId: 30, path: shared, mimeType: "image/heic", name: "IMG_0001.HEIC" },
        ]);
        insertSelfMessagePair(
          12,
          [{ attId: 31, path: distinct, mimeType: "image/heic", name: "IMG_0001.HEIC" }],
          { sent: DATE_2024_03_08_11AM, received: DATE_2024_03_08_11AM + 2_000_000_000 },
        );

        const noText = vi.fn(() =>
          Promise.resolve({ text: "", truncated: false, noText: true as const }),
        );
        const attSource = createAttSource(noText as AttachmentExtractFn);
        const first = await attSource.sync(null);

        expectOneDocumentPerId(first.documents);
        const photos = first.documents.filter((d) => d.metadata.documentType === "attachment");
        expect(photos).toHaveLength(2);
        const byMessage = new Map(photos.map((d) => [d.metadata.sourceUrl, d]));
        expect(byMessage.get("messages://open?message-guid=self-sent-10")?.sourceCreatedAt).toBe(
          "2024-03-08T10:00:00.000Z",
        );
        expect(byMessage.get("messages://open?message-guid=self-sent-12")?.sourceCreatedAt).toBe(
          "2024-03-08T11:00:00.000Z",
        );
        expectSnapshotListsExactlyTheDocuments(first);

        // Rendering the day again from scratch names every child the same.
        const again = await createAttSource(noText as AttachmentExtractFn).sync(null);
        expect(
          again.documents
            .filter((d) => d.metadata.documentType === "attachment")
            .map((d) => d.externalId)
            .sort(),
        ).toEqual(photos.map((d) => d.externalId).sort());
      });

      test("a received copy on the next day carries its file on that day too", async () => {
        // Copies either side of midnight belong to two day documents; each
        // day lists the file under its own parent, so the ids differ.
        insertSelfChat();
        const file = writeFile("late.md", "# late");
        insertSelfMessagePair(
          10,
          [{ attId: 40, path: file, mimeType: "text/markdown", name: "late.md" }],
          { sent: DATE_2024_03_08_11AM, received: DATE_2024_03_09_10AM },
        );

        const result = await createAttSource(textExtractor() as AttachmentExtractFn).sync(null);

        expectOneDocumentPerId(result.documents);
        const children = result.documents.filter((d) => d.metadata.documentType === "attachment");
        expect(children.map((d) => d.sourceCreatedAt).sort()).toEqual([
          "2024-03-08T11:00:00.000Z",
          "2024-03-09T10:00:00.000Z",
        ]);
        expectSnapshotListsExactlyTheDocuments(result);
      });
    });

    test("snapshot reconciliation includes extracted attachment child documents", async () => {
      const pdfPath = join(attTmpDir, "brief.pdf");
      writeFileSync(pdfPath, "fake pdf content");

      insertMessage(testDb, 1, 1, {
        text: "Here's the brief",
        handleId: 1,
        date: DATE_2024_03_08_10AM,
        hasAttachments: true,
      });
      insertAttachment(testDb, 1, 1, {
        filename: pdfPath,
        mimeType: "application/pdf",
        transferName: "brief.pdf",
        totalBytes: 2048,
      });

      mockExtract = vi.fn(async () => ({ text: "Extracted brief", pages: 1, truncated: false }));
      const attSource = createAttSource(mockExtract as AttachmentExtractFn);
      const result = await attSource.sync(null);
      const attachmentDoc = result.documents.find((d) => d.metadata.documentType === "attachment");

      expect(attachmentDoc).toBeDefined();
      expect(result.presentExternalIds).toContain("+14085550123:2024-03-08");
      expect(result.presentExternalIds).toContain(attachmentDoc!.externalId);
    });

    test("retries extraction when an iMessage attachment file appears after the row", async () => {
      const pdfPath = join(attTmpDir, "late.pdf");

      insertMessage(testDb, 1, 1, {
        text: "File is still downloading",
        handleId: 1,
        date: DATE_2024_03_08_10AM,
        hasAttachments: true,
      });
      insertAttachment(testDb, 1, 1, {
        filename: pdfPath,
        mimeType: "application/pdf",
        transferName: "late.pdf",
        totalBytes: 64,
      });

      mockExtract = vi.fn(async () => ({
        text: "Late extracted text",
        pages: 1,
        truncated: false,
      }));
      const attSource = createAttSource(mockExtract as AttachmentExtractFn);
      const first = await attSource.sync(null);
      // Not on disk yet: a failed read emits no child, but its id is listed.
      expect(first.documents).toHaveLength(1);
      expect(mockExtract).not.toHaveBeenCalled();
      const parent = first.documents[0];
      const [info] = parent.metadata.extra?.attachments as Array<{ attachmentId: string }>;
      expect(info).toMatchObject({ filename: "late.pdf", reason: "download-failed" });
      const childId = `${parent.externalId}/att/${info.attachmentId}`;
      expect(first.presentExternalIds).toContain(childId);

      writeFileSync(pdfPath, "now local");

      const second = await attSource.sync(first.cursor);
      expect(second.documents).toHaveLength(2);
      expect(mockExtract).toHaveBeenCalledOnce();
      const attachmentDoc = second.documents.find((d) => d.metadata.documentType === "attachment");
      expect(attachmentDoc?.content).toBe("Late extracted text");
      expect(attachmentDoc?.externalId).toBe(childId);
    });

    test("skips extraction when disabled (default config)", async () => {
      insertMessage(testDb, 1, 1, {
        text: "With attachment",
        handleId: 1,
        date: DATE_2024_03_08_10AM,
        hasAttachments: true,
      });
      insertAttachment(testDb, 1, 1, {
        filename: "/tmp/fake.pdf",
        mimeType: "application/pdf",
        transferName: "fake.pdf",
        totalBytes: 100,
      });

      // Default source — no extraction config
      const result = await source.sync(null);
      expect(result.documents).toHaveLength(1);
      expect(result.documents[0].metadata.documentType).toBe("conversation");
    });

    test("handles missing file gracefully", async () => {
      insertMessage(testDb, 1, 1, {
        text: "Missing file",
        handleId: 1,
        date: DATE_2024_03_08_10AM,
        hasAttachments: true,
      });
      insertAttachment(testDb, 1, 1, {
        filename: "/nonexistent/path/report.pdf",
        mimeType: "application/pdf",
        transferName: "report.pdf",
        totalBytes: 1024,
      });

      mockExtract = vi.fn(async () => ({ text: "text", pages: 1, truncated: false }));
      const attSource = createAttSource(mockExtract as AttachmentExtractFn);
      const result = await attSource.sync(null);

      // The PDF is offloaded, not gone: nothing is written for it, and its id
      // stays listed, so a child an earlier read left is kept.
      expect(result.documents).toHaveLength(1);
      const doc = result.documents[0];
      expect(doc.metadata.documentType).toBe("conversation");
      const atts = doc.metadata.extra?.attachments as any[];
      expect(atts[0].reason).toBe("download-failed");
      expect(mockExtract).not.toHaveBeenCalled();
      expect(result.presentExternalIds).toContain(`${doc.externalId}/att/${atts[0].attachmentId}`);
    });

    test("a video becomes a described child without being read", async () => {
      const clipPath = join(attTmpDir, "clip.mp4");
      writeFileSync(clipPath, "fake video");

      insertMessage(testDb, 1, 1, {
        text: "Video",
        handleId: 1,
        date: DATE_2024_03_08_10AM,
        hasAttachments: true,
      });
      insertAttachment(testDb, 1, 1, {
        filename: clipPath,
        mimeType: "video/mp4",
        transferName: "clip.mp4",
        totalBytes: 5000,
      });

      mockExtract = vi.fn(async () => ({ text: "text", pages: 1, truncated: false }));
      const attSource = createAttSource(mockExtract as AttachmentExtractFn);
      const result = await attSource.sync(null);

      expect(result.documents).toHaveLength(2);
      const parent = result.documents.find((d) => d.metadata.documentType === "conversation")!;
      const atts = parent.metadata.extra?.attachments as any[];
      expect(atts[0].reason).toBe("type-excluded");
      expect(atts[0].attachmentId).toBeDefined();
      expect(mockExtract).not.toHaveBeenCalled();
      const video = result.documents.find((d) => d.metadata.documentType === "attachment")!;
      expect(video).toMatchObject({
        title: "clip.mp4",
        content: "Video sent by +14085550123 on 2024-03-08 at 10:00",
        sourceCreatedAt: "2024-03-08T10:00:00.000Z",
        metadata: {
          sourceUrl: "messages://open?message-guid=msg-1",
          lowSignal: true,
          extra: { parentExternalId: parent.externalId, mimeType: "video/mp4", sizeBytes: 5000 },
        },
      });
      expect(video.extractedContentHash).toBeUndefined();
      // The parent keeps its plain marker; the link lives on the child only.
      expect(parent.content).toContain("[Video: clip.mp4]");
      expect(parent.content).not.toContain("messages://");
    });

    test("skips unsupported MIME types", async () => {
      const zipPath = join(attTmpDir, "bundle.zip");
      writeFileSync(zipPath, "fake archive");

      insertMessage(testDb, 1, 1, {
        text: "Archive",
        handleId: 1,
        date: DATE_2024_03_08_10AM,
        hasAttachments: true,
      });
      insertAttachment(testDb, 1, 1, {
        filename: zipPath,
        mimeType: "application/zip",
        transferName: "bundle.zip",
        totalBytes: 5000,
      });

      mockExtract = vi.fn(async () => ({ text: "text", pages: 1, truncated: false }));
      const attSource = createAttSource(mockExtract as AttachmentExtractFn);
      const result = await attSource.sync(null);

      expect(result.documents).toHaveLength(1);
      const atts = result.documents[0].metadata.extra?.attachments as any[];
      expect(atts[0].reason).toBe("type-excluded");
      expect(atts[0].attachmentId).toBeUndefined();
      expect(mockExtract).not.toHaveBeenCalled();
    });

    test("skips oversized attachments", async () => {
      const pdfPath = join(attTmpDir, "huge.pdf");
      writeFileSync(pdfPath, "x");

      insertMessage(testDb, 1, 1, {
        text: "Huge file",
        handleId: 1,
        date: DATE_2024_03_08_10AM,
        hasAttachments: true,
      });
      insertAttachment(testDb, 1, 1, {
        filename: pdfPath,
        mimeType: "application/pdf",
        transferName: "huge.pdf",
        totalBytes: 100_000_000, // 100MB
      });

      mockExtract = vi.fn(async () => ({ text: "text", pages: 1, truncated: false }));
      const attSource = createAttSource(mockExtract as AttachmentExtractFn);
      const result = await attSource.sync(null);

      // Too large to read, but still a PDF someone sent: described, not read.
      expect(result.documents).toHaveLength(2);
      const parent = result.documents.find((d) => d.metadata.documentType === "conversation")!;
      const atts = parent.metadata.extra?.attachments as any[];
      expect(atts[0].reason).toBe("too-large");
      expect(mockExtract).not.toHaveBeenCalled();
      const child = result.documents.find((d) => d.metadata.documentType === "attachment")!;
      expect(child.content).toBe("PDF sent by +14085550123 on 2024-03-08 at 10:00");
    });

    test("bounds the real attachment file when Messages understates its byte count", async () => {
      const filePath = join(attTmpDir, "document.rtf");
      writeFileSync(filePath, "x".repeat(128));
      insertMessage(testDb, 1, 1, {
        text: "A file with stale metadata",
        handleId: 1,
        date: DATE_2024_03_08_10AM,
        hasAttachments: true,
      });
      insertAttachment(testDb, 1, 1, {
        filename: filePath,
        mimeType: "application/rtf",
        transferName: "document.rtf",
        totalBytes: 1,
      });
      const extract = vi.fn(async () => ({ text: "must not read", truncated: false }));
      const source = createSource(provider, {
        sourceId: "apple-imessage:test@example.com",
        providerId: "apple:test@example.com",
        attachmentConfig: resolveAttachmentConfig({
          extractAttachments: true,
          attachmentMaxSizeBytes: 32,
        }),
        extractAttachment: extract,
      });
      const result = await source.sync(null);
      expect(extract).not.toHaveBeenCalled();
      const parent = result.documents.find((d) => d.metadata.documentType === "conversation")!;
      expect(parent.metadata.extra?.attachments).toEqual([
        expect.objectContaining({
          filename: "document.rtf",
          extracted: false,
          reason: "too-large",
        }),
      ]);
    });

    test("handles null mimeType", async () => {
      insertMessage(testDb, 1, 1, {
        text: "Unknown type",
        handleId: 1,
        date: DATE_2024_03_08_10AM,
        hasAttachments: true,
      });
      insertAttachment(testDb, 1, 1, {
        filename: "/tmp/whatever",
        transferName: "mystery.bin",
        totalBytes: 100,
        // no mimeType
      });

      mockExtract = vi.fn(async () => ({ text: "text", pages: 1, truncated: false }));
      const attSource = createAttSource(mockExtract as AttachmentExtractFn);
      const result = await attSource.sync(null);

      expect(result.documents).toHaveLength(1);
      const atts = result.documents[0].metadata.extra?.attachments as any[];
      expect(atts[0].reason).toBe("type-excluded");
      expect(mockExtract).not.toHaveBeenCalled();
    });

    test("expands ~ in file paths", async () => {
      // Create a temp file in the actual home directory
      const subDir = join(homedir(), ".omnesis-test-tmp");
      mkdirSync(subDir, { recursive: true });
      const pdfPath = join(subDir, "test.pdf");
      writeFileSync(pdfPath, "pdf content");

      try {
        const tildeFilename = `~/.omnesis-test-tmp/test.pdf`;
        insertMessage(testDb, 1, 1, {
          text: "Tilde path",
          handleId: 1,
          date: DATE_2024_03_08_10AM,
          hasAttachments: true,
        });
        insertAttachment(testDb, 1, 1, {
          filename: tildeFilename,
          mimeType: "application/pdf",
          transferName: "test.pdf",
          totalBytes: 512,
        });

        mockExtract = vi.fn(async () => ({ text: "Extracted", pages: 1, truncated: false }));
        const attSource = createAttSource(mockExtract as AttachmentExtractFn);
        const result = await attSource.sync(null);

        expect(result.documents).toHaveLength(2);
        expect(mockExtract).toHaveBeenCalledTimes(1);
      } finally {
        rmSync(subDir, { recursive: true, force: true });
      }
    });

    test("multiple attachments from different messages", async () => {
      const pdf1 = join(attTmpDir, "doc1.pdf");
      const pdf2 = join(attTmpDir, "doc2.pdf");
      writeFileSync(pdf1, "pdf 1");
      writeFileSync(pdf2, "pdf 2");

      insertMessage(testDb, 1, 1, {
        text: "First msg",
        handleId: 1,
        date: DATE_2024_03_08_10AM,
        hasAttachments: true,
      });
      insertAttachment(testDb, 1, 1, {
        filename: pdf1,
        mimeType: "application/pdf",
        transferName: "doc1.pdf",
        totalBytes: 500,
      });

      insertMessage(testDb, 2, 1, {
        text: "Second msg",
        handleId: 1,
        date: DATE_2024_03_08_11AM,
        hasAttachments: true,
      });
      insertAttachment(testDb, 2, 2, {
        filename: pdf2,
        mimeType: "application/pdf",
        transferName: "doc2.pdf",
        totalBytes: 600,
      });

      mockExtract = vi.fn(async () => ({ text: "Extracted text", pages: 1, truncated: false }));
      const attSource = createAttSource(mockExtract as AttachmentExtractFn);
      const result = await attSource.sync(null);

      expect(result.documents).toHaveLength(3); // 1 conversation + 2 attachments
      const attDocs = result.documents.filter((d) => d.metadata.documentType === "attachment");
      expect(attDocs).toHaveLength(2);
      expect(mockExtract).toHaveBeenCalledTimes(2);
    });

    test("parent doc includes attachment markers", async () => {
      const pdfPath = join(attTmpDir, "report.pdf");
      writeFileSync(pdfPath, "content");

      insertMessage(testDb, 1, 1, {
        text: "Check this",
        handleId: 1,
        date: DATE_2024_03_08_10AM,
        hasAttachments: true,
      });
      insertAttachment(testDb, 1, 1, {
        filename: pdfPath,
        mimeType: "application/pdf",
        transferName: "report.pdf",
        totalBytes: 1024,
      });

      mockExtract = vi.fn(async () => ({ text: "Text", pages: 1, truncated: false }));
      const attSource = createAttSource(mockExtract as AttachmentExtractFn);
      const result = await attSource.sync(null);

      const convDoc = result.documents.find((d) => d.metadata.documentType === "conversation")!;
      expect(convDoc.content).toContain("**Attachments:**");
      expect(convDoc.content).toContain("report.pdf");
      expect(convDoc.content).toContain("PDF");
      expect(convDoc.content).toContain("1KB");
    });

    test("a failed extraction emits nothing and keeps the child's id", async () => {
      const pdfPath = join(attTmpDir, "bad.pdf");
      writeFileSync(pdfPath, "corrupt");

      insertMessage(testDb, 1, 1, {
        text: "Bad file",
        handleId: 1,
        date: DATE_2024_03_08_10AM,
        hasAttachments: true,
      });
      insertAttachment(testDb, 1, 1, {
        filename: pdfPath,
        mimeType: "application/pdf",
        transferName: "bad.pdf",
        totalBytes: 100,
      });

      mockExtract = vi.fn(async () => null);
      const attSource = createAttSource(mockExtract as AttachmentExtractFn);
      const result = await attSource.sync(null);

      expect(result.documents).toHaveLength(1);
      const parent = result.documents[0];
      const atts = parent.metadata.extra?.attachments as any[];
      expect(atts[0].reason).toBe("extraction-failed");
      expect(atts[0].extracted).toBe(false);
      expect(result.presentExternalIds).toContain(
        `${parent.externalId}/att/${atts[0].attachmentId}`,
      );
    });

    test("an extracted child is kept, not overwritten, when its file goes missing", async () => {
      const scanPath = join(attTmpDir, "receipt.png");
      writeFileSync(scanPath, "scan bytes");
      insertMessage(testDb, 1, 1, {
        handleId: 1,
        date: DATE_2024_03_08_10AM,
        hasAttachments: true,
      });
      insertAttachment(testDb, 1, 1, {
        filename: scanPath,
        mimeType: "image/png",
        transferName: "receipt.png",
        totalBytes: 10,
      });

      mockExtract = vi.fn(async () => ({ text: "Invoice 4417 total 120.00", truncated: false }));
      const attSource = createAttSource(mockExtract as AttachmentExtractFn);
      const first = await attSource.sync(null);
      const textChild = first.documents.find((d) => d.metadata.documentType === "attachment")!;
      expect(textChild.content).toBe("Invoice 4417 total 120.00");

      // Offloaded to iCloud: the day is rendered again because the file changed.
      rmSync(scanPath);
      const second = await attSource.sync(first.cursor);
      expect(second.documents.map((d) => d.metadata.documentType)).toEqual(["conversation"]);
      expect(second.presentExternalIds).toContain(textChild.externalId);
      const [info] = second.documents[0].metadata.extra?.attachments as any[];
      expect(info).toMatchObject({ reason: "download-failed", extracted: false });
    });

    test("an OCR failure emits nothing and keeps the child's id", async () => {
      const photoPath = join(attTmpDir, "IMG_0001.HEIC");
      const otherPath = join(attTmpDir, "IMG_0002.HEIC");
      writeFileSync(photoPath, "photo one");
      writeFileSync(otherPath, "photo two");
      insertMessage(testDb, 1, 1, {
        handleId: 1,
        date: DATE_2024_03_08_10AM,
        hasAttachments: true,
      });
      insertAttachment(testDb, 1, 1, {
        filename: photoPath,
        mimeType: "image/heic",
        transferName: "IMG_0001.HEIC",
        totalBytes: 9,
      });
      insertAttachment(testDb, 2, 1, {
        filename: otherPath,
        mimeType: "image/heic",
        transferName: "IMG_0002.HEIC",
        totalBytes: 9,
      });

      // The OCR backend is configured but unavailable: one read returns
      // nothing, the other throws.
      mockExtract = vi.fn(async (data: Uint8Array) => {
        if (Buffer.from(data).toString() === "photo two") throw new Error("OCR backend error");
        return null;
      });
      const result = await createAttSource(mockExtract as AttachmentExtractFn).sync(null);

      expect(mockExtract).toHaveBeenCalledTimes(2);
      expect(mockExtract.mock.calls[0][2]).toMatchObject({ reportUnconfigured: true });
      expect(result.documents).toHaveLength(1);
      const parent = result.documents[0];
      const infos = parent.metadata.extra?.attachments as any[];
      expect(infos.map((i) => i.reason)).toEqual(["extraction-failed", "extraction-failed"]);
      for (const info of infos) {
        expect(result.presentExternalIds).toContain(
          `${parent.externalId}/att/${info.attachmentId}`,
        );
      }
    });

    test("a photo no configured OCR can read becomes a described child", async () => {
      const photoPath = join(attTmpDir, "IMG_0003.HEIC");
      writeFileSync(photoPath, "photo bytes");
      insertMessage(testDb, 1, 1, {
        handleId: 1,
        date: DATE_2024_03_08_10AM,
        hasAttachments: true,
      });
      insertAttachment(testDb, 1, 1, {
        filename: photoPath,
        mimeType: "image/heic",
        transferName: "IMG_0003.HEIC",
        totalBytes: 11,
      });

      mockExtract = vi.fn(async () => ({
        text: "",
        truncated: false,
        noExtractor: true as const,
      }));
      const result = await createAttSource(mockExtract as AttachmentExtractFn).sync(null);

      expect(result.documents).toHaveLength(2);
      const photo = result.documents.find((d) => d.metadata.documentType === "attachment")!;
      expect(photo.content).toBe("Photo sent by +14085550123 on 2024-03-08 at 10:00");
      const parent = result.documents.find((d) => d.metadata.documentType === "conversation")!;
      expect((parent.metadata.extra?.attachments as any[])[0].reason).toBe("extraction-failed");
    });

    test("with no extractor wired, a photo becomes a described child", async () => {
      const photoPath = join(attTmpDir, "IMG_0004.HEIC");
      writeFileSync(photoPath, "photo bytes");
      insertMessage(testDb, 1, 1, {
        handleId: 1,
        date: DATE_2024_03_08_10AM,
        hasAttachments: true,
      });
      insertAttachment(testDb, 1, 1, {
        filename: photoPath,
        mimeType: "image/heic",
        transferName: "IMG_0004.HEIC",
        totalBytes: 11,
      });

      const result = await createAttSource(undefined).sync(null);
      const photo = result.documents.find((d) => d.metadata.documentType === "attachment")!;
      expect(photo.metadata.lowSignal).toBe(true);
      expect(result.presentExternalIds).toContain(photo.externalId);
    });

    test("a photo whose OCR finds no text becomes a described child", async () => {
      const imagePath = join(attTmpDir, "blank.png");
      writeFileSync(imagePath, "image data");
      insertMessage(testDb, 1, 1, {
        text: "Attached image",
        handleId: 1,
        date: DATE_2024_03_08_10AM,
        hasAttachments: true,
      });
      insertAttachment(testDb, 1, 1, {
        filename: imagePath,
        mimeType: "image/png",
        transferName: "blank.png",
        totalBytes: 100,
      });

      mockExtract = vi.fn(() =>
        Promise.resolve({ text: "", truncated: false, noText: true as const }),
      );
      const result = await createAttSource(mockExtract as AttachmentExtractFn).sync(null);

      expect(result.documents).toHaveLength(2);
      const parent = result.documents.find((d) => d.metadata.documentType === "conversation")!;
      const atts = parent.metadata.extra?.attachments as any[];
      expect(atts[0]).toMatchObject({
        filename: "blank.png",
        extracted: false,
        reason: "no-text",
      });
      const photo = result.documents.find((d) => d.metadata.documentType === "attachment")!;
      expect(photo).toMatchObject({
        title: "blank.png",
        content: "Photo sent by +14085550123 on 2024-03-08 at 10:00",
        externalId: `${parent.externalId}/att/${atts[0].attachmentId}`,
        metadata: { sourceUrl: "messages://open?message-guid=msg-1", lowSignal: true },
      });
      expect(photo.extractedContentHash).toBeUndefined();
    });
  });

  describe("thumbnails", () => {
    let attTmpDir: string;
    let sink: FakePreviewSink;
    let renders: Array<{ path: string; mimeType: string }>;

    const image = {
      contentType: "image/jpeg" as const,
      width: 512,
      height: 384,
      capturedAt: "2024-03-08T10:05:00.000Z",
      bytes: new Uint8Array([0xff, 0xd8, 0xff, 0xe0]),
    };

    beforeEach(() => {
      attTmpDir = mkdtempSync(join(tmpdir(), "imessage-thumb-"));
      sink = fakePreviewSink();
      renders = [];
    });

    afterEach(() => {
      rmSync(attTmpDir, { recursive: true, force: true });
    });

    function thumbSource() {
      return new AppleIMessageSource(provider, {
        sourceId: "apple-imessage:test@icloud.com",
        providerId: "apple:test@icloud.com",
        attachmentConfig: resolveAttachmentConfig({ extractAttachments: true }),
        previews: sink,
        previewLedgerPath: join(tmpDir, "state", "imessage-previews.db"),
        renderPreview: async (path, mimeType) => {
          renders.push({ path, mimeType });
          return image;
        },
      });
    }

    /** A photo message with its file on disk, unless `onDisk` is false. */
    function photoMessage(rowId: number, date: number, opts: { onDisk?: boolean } = {}) {
      const path = join(attTmpDir, `IMG_${rowId}.HEIC`);
      if (opts.onDisk !== false) writeFileSync(path, `invented photo ${rowId}`);
      insertMessage(testDb, rowId, 1, { handleId: 1, date, hasAttachments: true });
      insertAttachment(testDb, rowId, rowId, {
        filename: path,
        mimeType: "image/heic",
        transferName: `IMG_${rowId}.HEIC`,
        totalBytes: 2048,
      });
      return path;
    }

    async function settle() {
      await sink.settled();
      await new Promise((resolve) => setImmediate(resolve));
    }

    test("offers a photo's thumbnail once, for its own document, while the day is rewritten", async () => {
      const path = photoMessage(1, DATE_2024_03_08_10AM);
      const attSource = thumbSource();
      const first = await attSource.sync(null);
      await settle();
      const photo = first.documents.find((d) => d.metadata.documentType === "attachment")!;
      expect(sink.offers.map((o) => o.externalId)).toEqual([photo.externalId]);
      expect(sink.offers[0]!.outcome).toBe("stored");
      expect(renders).toEqual([{ path, mimeType: "image/heic" }]);

      // A new message rewrites the day and its photo; the photo is not offered again.
      insertMessage(testDb, 2, 1, { text: "Lovely", handleId: 1, date: DATE_2024_03_08_11AM });
      const second = await attSource.sync(first.cursor);
      await settle();
      expect(second.documents.some((d) => d.externalId === photo.externalId)).toBe(true);
      expect(sink.offers).toHaveLength(1);
      attSource.dispose();
    });

    test("a resync forgets what was offered and offers it again", async () => {
      photoMessage(1, DATE_2024_03_08_10AM);
      const attSource = thumbSource();
      await attSource.sync(null);
      await settle();
      expect(sink.offers).toHaveLength(1);

      await attSource.sync(null);
      await settle();
      expect(sink.offers).toHaveLength(2);
      expect(sink.offers[1]!.externalId).toBe(sink.offers[0]!.externalId);
      attSource.dispose();
    });

    test("a file not on disk gets no offer, and is offered once it arrives", async () => {
      const path = photoMessage(1, DATE_2024_03_08_10AM, { onDisk: false });
      const attSource = thumbSource();
      const first = await attSource.sync(null);
      await settle();
      // The photo is described, so its document exists, but there is nothing to render.
      expect(first.documents.some((d) => d.metadata.documentType === "attachment")).toBe(true);
      expect(sink.offers).toHaveLength(0);

      // The file arrives from iCloud: the day's signature changes and the day
      // is written again with no new message, offering the thumbnail.
      writeFileSync(path, "invented photo, downloaded");
      const second = await attSource.sync(first.cursor);
      await settle();
      expect(second.documents.some((d) => d.metadata.documentType === "attachment")).toBe(true);
      expect(sink.offers).toHaveLength(1);
      expect(renders).toEqual([{ path, mimeType: "image/heic" }]);
      attSource.dispose();
    });

    test("a refused thumbnail waits for the file to change; a deferred one is offered when due", async () => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date("2024-03-08T12:00:00Z"));
      photoMessage(1, DATE_2024_03_08_10AM);
      const refusedPath = photoMessage(2, DATE_2024_03_08_11AM);
      const attSource = thumbSource();
      // Offers go newest first, so the first is the later photo.
      sink.answerWith((externalId) =>
        externalId === sink.offers[0]?.externalId ? "refused" : "deferred",
      );
      const first = await attSource.sync(null);
      await settle();
      expect(sink.offers.map((o) => o.outcome).sort()).toEqual(["deferred", "refused"]);
      const refusedId = sink.offers.find((o) => o.outcome === "refused")!.externalId;
      const deferredId = sink.offers.find((o) => o.outcome === "deferred")!.externalId;
      sink.answerWith("stored");

      // Before the deferred one is due, a pass offers nothing.
      vi.setSystemTime(new Date("2024-03-08T12:00:30Z"));
      const second = await attSource.sync(first.cursor);
      await settle();
      expect(sink.offers).toHaveLength(2);

      // Once due, the next pass that reaches the tail offers it again.
      vi.setSystemTime(new Date("2024-03-08T12:02:00Z"));
      const third = await attSource.sync(second.cursor);
      await settle();
      expect(sink.offers.slice(2).map((o) => o.externalId)).toEqual([deferredId]);

      // The refused file is offered again only after it changes.
      utimesSync(refusedPath, new Date("2024-03-08T12:03:00Z"), new Date("2024-03-08T12:03:00Z"));
      await attSource.sync(third.cursor);
      await settle();
      expect(sink.offers.slice(3).map((o) => o.externalId)).toEqual([refusedId]);
      attSource.dispose();
    });

    test("a thumbnail is offered at the next pass when its page was not written, or the source was replaced", async () => {
      photoMessage(1, DATE_2024_03_08_10AM);
      // The host drops the offer without asking for the thumbnail.
      const offer = vi.spyOn(sink, "offer").mockResolvedValueOnce("deferred");
      const before = thumbSource();
      const first = await before.sync(null);
      await settle();
      expect(sink.offers).toHaveLength(0);

      // Its next offer has no answer yet when another instance takes over.
      offer.mockReturnValueOnce(new Promise(() => {}));
      const second = await before.sync(first.cursor);
      expect(offer).toHaveBeenCalledTimes(2);
      before.dispose();
      const after = thumbSource();
      await after.sync(second.cursor);
      await settle();
      expect(sink.offers.map((o) => o.outcome)).toEqual(["stored"]);
      after.dispose();
    });

    test("a document the gateway does not know is forgotten and offered with its day again", async () => {
      photoMessage(1, DATE_2024_03_08_10AM);
      const attSource = thumbSource();
      sink.answerWith("not-found");
      const first = await attSource.sync(null);
      await settle();
      sink.answerWith("stored");
      insertMessage(testDb, 2, 1, { text: "Again", handleId: 1, date: DATE_2024_03_08_11AM });
      await attSource.sync(first.cursor);
      await settle();
      expect(sink.offers.map((o) => o.outcome)).toEqual(["not-found", "stored"]);
      attSource.dispose();
    });

    test("offers at most 100 per pass, newest first, and the rest on later passes", async () => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date("2024-03-08T12:00:00Z"));
      for (let i = 1; i <= 103; i++) photoMessage(i, DATE_2024_03_08_10AM + i * 1_000_000_000);
      const attSource = thumbSource();
      const first = await attSource.sync(null);
      await settle();
      expect(sink.offers).toHaveLength(100);
      const newest = renders.map((r) => r.path);
      expect(newest[0]).toBe(join(attTmpDir, "IMG_103.HEIC"));
      expect(newest).not.toContain(join(attTmpDir, "IMG_3.HEIC"));

      vi.setSystemTime(new Date("2024-03-08T12:00:01Z"));
      await attSource.sync(first.cursor);
      await settle();
      expect(sink.offers).toHaveLength(103);
      expect(
        renders
          .slice(100)
          .map((r) => r.path)
          .sort(),
      ).toEqual([1, 2, 3].map((i) => join(attTmpDir, `IMG_${i}.HEIC`)).sort());
      attSource.dispose();
    });

    test("a source without a sink offers nothing and opens no ledger", async () => {
      photoMessage(1, DATE_2024_03_08_10AM);
      const plain = new AppleIMessageSource(provider, {
        sourceId: "apple-imessage:test@icloud.com",
        providerId: "apple:test@icloud.com",
        attachmentConfig: resolveAttachmentConfig({ extractAttachments: true }),
        previewLedgerPath: join(tmpDir, "state", "imessage-previews.db"),
      });
      await plain.sync(null);
      expect(existsSync(join(tmpDir, "state", "imessage-previews.db"))).toBe(false);
    });
  });

  describe("dataCutoff", () => {
    test("excludes messages sent before the cutoff", async () => {
      // Message on 2024-03-08 (before cutoff)
      insertMessage(testDb, 1, 1, {
        text: "Old message",
        handleId: 1,
        date: DATE_2024_03_08_10AM,
      });
      // Message on 2024-03-09 (at or after cutoff)
      insertMessage(testDb, 2, 1, {
        text: "New message",
        handleId: 1,
        date: DATE_2024_03_09_10AM,
      });

      const cutoffSource = createSource(provider, {
        sourceId: "apple-imessage:test@icloud.com",
        providerId: "apple:test@icloud.com",
        dataCutoff: "2024-03-09T00:00:00Z",
      });
      const result = await cutoffSource.sync(null);
      expect(result.documents).toHaveLength(1);
      expect(result.documents[0].content).toContain("New message");
      expect(result.documents[0].content).not.toContain("Old message");
    });

    test("includes all messages when no cutoff is set", async () => {
      insertMessage(testDb, 1, 1, {
        text: "Old message",
        handleId: 1,
        date: DATE_2024_03_08_10AM,
      });
      insertMessage(testDb, 2, 1, {
        text: "New message",
        handleId: 1,
        date: DATE_2024_03_09_10AM,
      });

      const result = await source.sync(null);
      // Both messages produce documents (two different days)
      expect(result.documents).toHaveLength(2);
    });

    test("advances cursor past filtered-out messages", async () => {
      // Two old messages before cutoff
      insertMessage(testDb, 1, 1, {
        text: "Old 1",
        handleId: 1,
        date: DATE_2024_03_08_10AM,
      });
      insertMessage(testDb, 2, 1, {
        text: "Old 2",
        handleId: 1,
        date: DATE_2024_03_08_11AM,
      });

      const cutoffSource = createSource(provider, {
        sourceId: "apple-imessage:test@icloud.com",
        providerId: "apple:test@icloud.com",
        dataCutoff: "2024-03-09T00:00:00Z",
      });
      const result = await cutoffSource.sync(null);
      expect(result.documents).toHaveLength(0);
      // Cursor should have advanced past row 2 even though messages were filtered
      const cursor = result.cursor as { lastRowId: number };
      expect(cursor.lastRowId).toBe(2);
    });

    test("bootstrap bumps cursor past pre-cutoff rows in one shot, no walk", async () => {
      // 5 old messages, 1 recent. Without the cutoff bump, bootstrap paged through all 6
      // ROWIDs even though only 1 produced a doc. With the cutoff bump,
      // ROWIDs 1..5 are skipped and the fetch starts from ROWID 6.
      for (let i = 1; i <= 5; i++) {
        insertMessage(testDb, i, 1, {
          text: `Old ${i}`,
          handleId: 1,
          date: DATE_2024_03_08_10AM,
        });
      }
      insertMessage(testDb, 6, 1, {
        text: "Recent",
        handleId: 1,
        date: DATE_2024_03_09_10AM,
      });

      const cutoffSource = createSource(provider, {
        sourceId: "apple-imessage:test@icloud.com",
        providerId: "apple:test@icloud.com",
        dataCutoff: "2024-03-09T00:00:00Z",
      });
      const result = await cutoffSource.sync(null);

      expect(result.documents).toHaveLength(1);
      expect(result.documents[0].content).toContain("Recent");
      // Cursor lands on the recent message's ROWID — proof the bump
      // didn't skip past anything within the post-cutoff range.
      const cursor = result.cursor as { lastRowId: number };
      expect(cursor.lastRowId).toBe(6);
    });

    test("cutoff bootstrap does not skip lower-ROWID recent messages when old rows were restored later", async () => {
      insertMessage(testDb, 1, 1, {
        text: "Recent but low rowid",
        handleId: 1,
        date: DATE_2024_03_09_10AM,
      });
      insertMessage(testDb, 2, 1, {
        text: "Restored old row",
        handleId: 1,
        date: DATE_2024_03_08_10AM,
      });

      const cutoffSource = createSource(provider, {
        sourceId: "apple-imessage:test@icloud.com",
        providerId: "apple:test@icloud.com",
        dataCutoff: "2024-03-09T00:00:00Z",
      });
      const result = await cutoffSource.sync(null);

      expect(result.documents).toHaveLength(1);
      expect(result.documents[0].content).toContain("Recent but low rowid");
      expect(result.documents[0].content).not.toContain("Restored old row");
      const cursor = result.cursor as { lastRowId: number };
      expect(cursor.lastRowId).toBe(2);
    });
  });

  describe("snapshot reconciliation", () => {
    test("emits presentExternalIds covering every (chat, day) pair on bootstrap completion", async () => {
      insertMessage(testDb, 1, 1, {
        text: "Mar 8 morning",
        handleId: 1,
        date: DATE_2024_03_08_10AM,
      });
      insertMessage(testDb, 2, 1, {
        text: "Mar 8 evening",
        handleId: 1,
        date: DATE_2024_03_08_11AM,
      });
      insertMessage(testDb, 3, 2, { text: "Mar 9 group", handleId: 2, date: DATE_2024_03_09_10AM });

      const result = await source.sync(null);
      expect(result.hasMore).toBe(false);
      // 3 messages → 2 day-keys (chat 1: Mar 8, chat 2: Mar 9).
      expect(result.issues).toEqual([]);
      // Mar 8 has 2 messages but they collapse into one (chat, date) pair.
      expect(result.presentExternalIds?.sort()).toEqual([
        "+14085550123:2024-03-08",
        "chat-group-1:2024-03-09",
      ]);
    });

    test("hard-deleted messages drop from the snapshot — gateway will reconcile the day-doc", async () => {
      insertMessage(testDb, 1, 1, { text: "Keep", handleId: 1, date: DATE_2024_03_08_10AM });
      insertMessage(testDb, 2, 1, { text: "Doomed", handleId: 1, date: DATE_2024_03_09_10AM });

      const first = await source.sync(null);
      expect(first.presentExternalIds?.sort()).toEqual([
        "+14085550123:2024-03-08",
        "+14085550123:2024-03-09",
      ]);

      // iMessage hard-deletes the row entirely on permanent delete.
      testDb.prepare("DELETE FROM message WHERE ROWID = 2").run();
      testDb.prepare("DELETE FROM chat_message_join WHERE message_id = 2").run();

      // The tail ROWID regressed, so the source re-bootstraps and re-emits
      // the surviving day while the snapshot omits the deleted day.
      const second = await source.sync(first.cursor);
      expect(second.documents).toHaveLength(1);
      expect(second.documents[0].content).toContain("Keep");
      expect(second.presentExternalIds).toEqual(["+14085550123:2024-03-08"]);
    });

    test("deleting one message from a non-empty day re-emits the changed day document", async () => {
      insertMessage(testDb, 1, 1, {
        text: "Keep this",
        handleId: 1,
        date: DATE_2024_03_08_10AM,
      });
      insertMessage(testDb, 2, 1, {
        text: "Remove this",
        handleId: 1,
        date: DATE_2024_03_08_11AM,
      });

      const first = await source.sync(null);
      expect(first.documents[0].content).toContain("Remove this");

      testDb.prepare("DELETE FROM message WHERE ROWID = 2").run();
      testDb.prepare("DELETE FROM chat_message_join WHERE message_id = 2").run();

      const second = await source.sync(first.cursor);
      expect(second.presentExternalIds).toEqual(["+14085550123:2024-03-08"]);
      expect(second.documents).toHaveLength(1);
      expect(second.documents[0].content).toContain("Keep this");
      expect(second.documents[0].content).not.toContain("Remove this");
      expect(second.documents[0].metadata.extra?.messageCount).toBe(1);
    });

    test("editing an existing message row re-emits the changed day document without a new ROWID", async () => {
      insertMessage(testDb, 1, 1, {
        text: "Draft wording",
        handleId: 1,
        date: DATE_2024_03_08_10AM,
      });

      const first = await source.sync(null);
      expect(first.documents[0].content).toContain("Draft wording");

      testDb.prepare("UPDATE message SET text = ? WHERE ROWID = 1").run("Edited wording");

      const second = await source.sync(first.cursor);
      expect(second.documents).toHaveLength(1);
      expect(second.documents[0].content).toContain("Edited wording");
      expect(second.documents[0].content).not.toContain("Draft wording");
    });

    test("legacy cursors without day signatures re-emit current day documents once", async () => {
      insertMessage(testDb, 1, 1, {
        text: "Before upgrade",
        handleId: 1,
        date: DATE_2024_03_08_10AM,
      });

      const first = await source.sync(null);
      testDb.prepare("UPDATE message SET text = ? WHERE ROWID = 1").run("After upgrade");
      const { dayIndex: _dayIndex, ...withoutSignatures } = first.cursor as AppleIMessageSyncCursor;

      const second = await source.sync(withoutSignatures);
      expect(second.documents).toHaveLength(1);
      expect(second.documents[0].content).toContain("After upgrade");
      expect(second.documents[0].content).not.toContain("Before upgrade");
      expect([...dayRecords(second.cursor).keys()]).toEqual(["+14085550123:2024-03-08"]);
    });

    test("group roster changes re-emit the changed day document without a new message ROWID", async () => {
      insertHandle(testDb, 40, "sarah.mendez@example.com");
      insertHandle(testDb, 41, "jamie.lopez@example.com");
      insertHandle(testDb, 42, "david.lin@example.com");
      insertChat(testDb, 40, "snapshot-roster-group", {
        style: 43,
        displayName: "release planning",
        handleIds: [40, 41],
      });
      insertMessage(testDb, 40, 40, {
        text: "Initial roster",
        handleId: 40,
        date: DATE_2024_03_08_10AM,
      });

      const first = await source.sync(null);
      expect(first.documents[0].metadata.extra?.participantHandles).toEqual([
        "jamie.lopez@example.com",
        "sarah.mendez@example.com",
      ]);

      testDb.prepare("INSERT INTO chat_handle_join (chat_id, handle_id) VALUES (?, ?)").run(40, 42);

      const second = await source.sync(first.cursor);
      const group = second.documents.find(
        (doc) => doc.externalId === "snapshot-roster-group:2024-03-08",
      );
      expect(group).toBeDefined();
      expect(group!.metadata.extra?.participantHandles).toEqual([
        "david.lin@example.com",
        "jamie.lopez@example.com",
        "sarah.mendez@example.com",
      ]);
    });

    test("attachment metadata changes re-emit the changed day document without a new message ROWID", async () => {
      insertMessage(testDb, 1, 1, {
        text: "See attachment",
        handleId: 1,
        date: DATE_2024_03_08_10AM,
        hasAttachments: true,
      });
      insertAttachment(testDb, 1, 1, {
        filename: "~/Library/Messages/Attachments/report.pdf",
        mimeType: "application/pdf",
        transferName: "old-name.pdf",
        totalBytes: 100,
      });

      const first = await source.sync(null);
      expect(first.documents[0].content).toContain("[PDF: old-name.pdf]");

      testDb.prepare("UPDATE attachment SET transfer_name = ? WHERE ROWID = 1").run("new-name.pdf");

      const second = await source.sync(first.cursor);
      expect(second.documents).toHaveLength(1);
      expect(second.documents[0].content).toContain("[PDF: new-name.pdf]");
      expect(second.documents[0].content).not.toContain("[PDF: old-name.pdf]");
    });

    test("paginated bootstrap (hasMore=true) does NOT emit presentExternalIds", async () => {
      // Force pagination: PAGE_SIZE = 500. Insert 501.
      // Seeding runs in a single transaction: each bare INSERT would otherwise
      // commit (and fsync) on its own, which costs tens of seconds for 501 rows.
      testDb.transaction(() => {
        for (let i = 1; i <= 501; i++) {
          insertMessage(testDb, i, 1, {
            text: `m${i}`,
            handleId: 1,
            // One minute apart, so the whole run lands on a single day and the
            // count of distinct day keys differs from the message count.
            date: DATE_2024_03_08_10AM + i * 60 * 1_000_000_000,
          });
        }
      })();

      const r1 = await source.sync(null);
      expect(r1.hasMore).toBe(true);
      expect(r1.presentExternalIds).toBeUndefined();

      const r2 = await source.sync(r1.cursor);
      expect(r2.hasMore).toBe(false);
      expect(r2.presentExternalIds).toBeDefined();
      expect(r2.presentExternalIds!.length).toBeGreaterThan(0);
    });

    test("system-only days stay in the snapshot because the source emits them", async () => {
      insertMessage(testDb, 1, 1, { text: "Real", handleId: 1, date: DATE_2024_03_08_10AM });
      insertMessage(testDb, 2, 1, {
        text: "System",
        handleId: 1,
        date: DATE_2024_03_09_10AM,
        isSystemMessage: true,
      });

      const result = await source.sync(null);
      expect(result.presentExternalIds?.sort()).toEqual([
        "+14085550123:2024-03-08",
        "+14085550123:2024-03-09",
      ]);
    });
  });

  describe("contact names", () => {
    const handle = "+15550100123";
    let addressBook: Db;
    let namedProvider: AppleProvider;
    let named: AppleIMessageSource;

    beforeEach(async () => {
      const contactsDir = join(tmpDir, "AddressBook");
      mkdirSync(contactsDir);
      addressBook = createAddressBook(join(contactsDir, "AddressBook-v22.abcddb"));
      insertHandle(testDb, 3, handle);
      insertChat(testDb, 3, handle, { handleIds: [3] });
      namedProvider = new AppleProvider({
        notesDbPath: join(tmpDir, "nonexistent.sqlite"),
        remindersDirPath: join(tmpDir, "nonexistent-dir"),
        imessageDbPath: join(tmpDir, "chat.db"),
        contactsDirPath: contactsDir,
        accountId: "test@icloud.com",
      });
      await namedProvider.initialize();
      named = new AppleIMessageSource(namedProvider, {
        sourceId: "apple-imessage:test@icloud.com",
        providerId: "apple:test@icloud.com",
      });
    });

    afterEach(async () => {
      addressBook.close();
      await namedProvider.disconnect();
    });

    function dayNs(day: number, hour = 0, minute = 42): number {
      return dateToImessageNs(new Date(Date.UTC(2026, 10, day, hour, minute)));
    }

    test("titles, transcript lines and the participant carry the contact's name", async () => {
      addContact(addressBook, 1, {
        firstName: "Maya",
        lastName: "Reeves",
        phones: ["+1 555 010 0123"],
      });
      addContact(addressBook, 2, {
        firstName: "Jamie",
        lastName: "Lopez",
        emails: ["friend@example.com"],
      });
      insertMessage(testDb, 1, 3, { text: "Running late", handleId: 3, date: dayNs(20) });
      insertMessage(testDb, 2, 3, { text: "No problem", isFromMe: true, date: dayNs(20, 0, 43) });
      insertMessage(testDb, 3, 2, { text: "Chapter four", handleId: 2, date: dayNs(20, 18, 5) });

      const result = await named.sync(null);
      const oneToOne = result.documents.find((d) => d.externalId === `${handle}:2026-11-20`)!;
      expect(oneToOne.title).toBe("+15550100123 (Maya Reeves) — 2026-11-20");
      expect(oneToOne.content).toContain("**00:42** +15550100123 (Maya Reeves): Running late");
      expect(oneToOne.content).toContain("**00:43** You: No problem");
      expect(oneToOne.metadata.people?.find((p) => !p.isSelf)?.name).toBe("Maya Reeves");

      const group = result.documents.find((d) => d.externalId === "chat-group-1:2026-11-20")!;
      expect(group.title).toBe("Family — 2026-11-20");
      expect(group.content).toContain("**18:05** friend@example.com (Jamie Lopez): Chapter four");
      expect(group.metadata.people?.find((p) => p.emails?.[0] === "friend@example.com")?.name).toBe(
        "Jamie Lopez",
      );
    });

    test("a day with no named handle keeps the signature it had before names existed", async () => {
      addContact(addressBook, 1, {
        firstName: "Jamie",
        lastName: "Lopez",
        phones: ["+15550100999"],
      });
      insertMessage(testDb, 1, 3, { text: "Running late", handleId: 3, date: dayNs(20) });
      const plain = await source.sync(null);
      const withBook = await named.sync(null);
      expect(withBook.documents[0].title).toBe("+15550100123 — 2026-11-20");
      expect(dayRecords(withBook.cursor)).toEqual(dayRecords(plain.cursor));
    });

    test("a contact added or renamed later re-emits that chat's days on the next sync", async () => {
      insertMessage(testDb, 1, 3, { text: "Running late", handleId: 3, date: dayNs(19) });
      insertMessage(testDb, 2, 3, { text: "Here now", handleId: 3, date: dayNs(20) });
      insertMessage(testDb, 3, 2, { text: "Unrelated", handleId: 2, date: dayNs(20) });

      const first = await named.sync(null);
      expect(first.documents.map((d) => d.title).sort()).toEqual([
        "+15550100123 — 2026-11-19",
        "+15550100123 — 2026-11-20",
        "Family — 2026-11-20",
      ]);

      addContact(addressBook, 1, {
        firstName: "Maya",
        lastName: "Reeves",
        phones: ["+15550100123"],
      });
      const added = await named.sync(first.cursor);
      expect(added.documents.map((d) => d.title).sort()).toEqual([
        "+15550100123 (Maya Reeves) — 2026-11-19",
        "+15550100123 (Maya Reeves) — 2026-11-20",
      ]);

      const unchanged = await named.sync(added.cursor);
      expect(unchanged.documents).toEqual([]);

      renameContact(addressBook, 1, { firstName: "Sarah", lastName: "Mendez" });
      const renamed = await named.sync(unchanged.cursor);
      expect(renamed.documents.map((d) => d.title).sort()).toEqual([
        "+15550100123 (Sarah Mendez) — 2026-11-19",
        "+15550100123 (Sarah Mendez) — 2026-11-20",
      ]);
      expect(renamed.documents[0].content).toContain("+15550100123 (Sarah Mendez): ");
    });

    test("a handle two contacts claim shows no name", async () => {
      addContact(addressBook, 1, {
        firstName: "Maya",
        lastName: "Reeves",
        phones: ["+15550100123"],
      });
      addContact(addressBook, 2, {
        firstName: "Jamie",
        lastName: "Lopez",
        phones: ["+15550100123"],
      });
      insertMessage(testDb, 1, 3, { text: "Running late", handleId: 3, date: dayNs(20) });

      const result = await named.sync(null);
      expect(result.documents[0].title).toBe("+15550100123 — 2026-11-20");
      expect(result.documents[0].content).toContain("**00:42** +15550100123: Running late");
    });

    test("a mass rename re-renders a bounded share of days per run, newest first", async () => {
      const days = 203;
      for (let i = 0; i < days; i++) {
        insertMessage(testDb, i + 1, 3, {
          text: `Day ${i}`,
          handleId: 3,
          date: dateToImessageNs(new Date(Date.UTC(2026, 0, 1 + i, 9))),
        });
      }
      const first = await named.sync(null);
      expect(first.documents).toHaveLength(days);

      addContact(addressBook, 1, {
        firstName: "Maya",
        lastName: "Reeves",
        phones: ["+15550100123"],
      });
      const second = await named.sync(first.cursor);
      expect(second.documents).toHaveLength(200);
      expect(second.documents.every((d) => d.title.includes("(Maya Reeves)"))).toBe(true);
      const renderedDates = second.documents.map((d) => d.externalId.slice(-10)).sort();
      expect(renderedDates[0]).toBe("2026-01-04");

      const third = await named.sync(second.cursor);
      expect(third.documents.map((d) => d.externalId.slice(-10)).sort()).toEqual([
        "2026-01-01",
        "2026-01-02",
        "2026-01-03",
      ]);
      expect(third.documents.every((d) => d.title.includes("(Maya Reeves)"))).toBe(true);

      const fourth = await named.sync(third.cursor);
      expect(fourth.documents).toEqual([]);
      expect(fourth.presentExternalIds).toBeUndefined();
    });

    test("message changes are not held back by the rename bound", async () => {
      insertMessage(testDb, 1, 3, { text: "Draft", handleId: 3, date: dayNs(20) });
      const first = await named.sync(null);

      addContact(addressBook, 1, {
        firstName: "Maya",
        lastName: "Reeves",
        phones: ["+15550100123"],
      });
      testDb.prepare("UPDATE message SET text = ? WHERE ROWID = 1").run("Edited");
      const second = await named.sync(first.cursor);
      expect(second.documents).toHaveLength(1);
      expect(second.documents[0].content).toContain("+15550100123 (Maya Reeves): Edited");
    });
  });

  describe("attachment text cache and media backfill", () => {
    const CHAT = "+15550100123";
    let mediaDir: string;
    let extract: ReturnType<typeof vi.fn<AttachmentExtractFn>>;
    let nextRowId: number;

    beforeEach(() => {
      mediaDir = mkdtempSync(join(tmpdir(), "imessage-media-"));
      insertHandle(testDb, 3, CHAT);
      insertChat(testDb, 3, CHAT, { handleIds: [3] });
      extract = vi.fn<AttachmentExtractFn>(async () => ({
        text: "",
        truncated: false,
        noText: true,
      }));
      nextRowId = 100;
    });

    afterEach(() => {
      rmSync(mediaDir, { recursive: true, force: true });
    });

    function mediaSource(
      opts: {
        configDir?: string;
        previews?: FakePreviewSink;
        thumbnailsSwitchedOff?: boolean;
      } = {},
    ): AppleIMessageSource {
      return new AppleIMessageSource(provider, {
        sourceId: "apple-imessage:test@icloud.com",
        providerId: "apple:test@icloud.com",
        attachmentConfig: resolveAttachmentConfig({ extractAttachments: true }),
        extractAttachment: extract,
        configDir: opts.configDir,
        thumbnailsSwitchedOff: opts.thumbnailsSwitchedOff,
        ...(opts.previews
          ? {
              previews: opts.previews,
              previewLedgerPath: join(tmpDir, "state", "imessage-previews.db"),
              renderPreview: async () => ({
                contentType: "image/jpeg" as const,
                width: 256,
                height: 192,
                capturedAt: "2024-01-05T10:00:00.000Z",
                bytes: new Uint8Array([0xff, 0xd8, 0xff, 0xe0]),
              }),
            }
          : {}),
      });
    }

    function dayKey(day: number): string {
      return `${CHAT}:2024-01-${String(day).padStart(2, "0")}`;
    }

    /** Messages from Maya Reeves on 2024-01-`day`, each carrying one file, which is returned. */
    function sendFiles(
      day: number,
      count = 1,
      file: { ext: string; mimeType: string } = { ext: "HEIC", mimeType: "image/heic" },
    ): string[] {
      const at = dateToImessageNs(new Date(Date.UTC(2024, 0, day, 10)));
      const paths: string[] = [];
      testDb.transaction(() => {
        for (let i = 0; i < count; i++) {
          const rowId = nextRowId++;
          const path = join(mediaDir, `FILE_${rowId}.${file.ext}`);
          writeFileSync(path, `invented file ${rowId}`);
          insertMessage(testDb, rowId, 3, {
            handleId: 3,
            date: at + i * 1e9,
            hasAttachments: true,
          });
          insertAttachment(testDb, rowId, rowId, {
            filename: path,
            mimeType: file.mimeType,
            transferName: `FILE_${rowId}.${file.ext}`,
            totalBytes: 2048,
          });
          paths.push(path);
        }
      })();
      return paths;
    }

    function sendText(day: number, text: string): void {
      const rowId = nextRowId++;
      insertMessage(testDb, rowId, 3, {
        text,
        handleId: 3,
        date: dateToImessageNs(new Date(Date.UTC(2024, 0, day, 18))),
      });
    }

    function parents(documents: DocumentInput[]): string[] {
      return documents
        .filter((d) => d.metadata.documentType === "conversation")
        .map((d) => d.externalId);
    }

    function children(documents: DocumentInput[]): DocumentInput[] {
      return documents.filter((d) => d.metadata.documentType === "attachment");
    }

    function backfillOf(cursor: SyncCursor): AppleIMessageSyncCursor["mediaBackfill"] {
      return (cursor as AppleIMessageSyncCursor).mediaBackfill;
    }

    /** The cursor of a collector that synced everything before the media backfill existed. */
    async function legacyCursor(source: AppleIMessageSource): Promise<SyncCursor> {
      const { cursor } = await source.sync(null);
      const { mediaBackfill: _done, ...legacy } = cursor as AppleIMessageSyncCursor;
      return legacy;
    }

    describe("a resync limited to pictures or PDFs", () => {
      const PDF = { ext: "pdf", mimeType: "application/pdf" };
      const signal = new AbortController().signal;

      test("pictures come back described with a small copy, their text unread and the rest untouched", async () => {
        sendFiles(5);
        sendFiles(5, 1, PDF);
        const off = mediaSource();
        const first = await off.sync(null);
        off.dispose();
        extract.mockClear();

        const sink = fakePreviewSink();
        const source = mediaSource({ previews: sink });
        const page = await source.syncContent(null, { content: "pictures", signal });
        await sink.settled();

        const photo = children(first.documents).find((d) => (d.title ?? "").includes("HEIC"))!;
        expect(page).toMatchObject({ hasMore: false, seen: 1, failed: 0 });
        expect(page.documents.map((d) => d.externalId)).toEqual([photo.externalId]);
        expect(page.documents[0]!.metadata.contentState).toBe("description");
        expect(sink.offers.map((o) => o.externalId)).toEqual([photo.externalId]);
        expect(extract).not.toHaveBeenCalled();
        expect(Object.keys(page).sort()).toEqual(
          ["cursor", "documents", "failed", "hasMore", "seen"].sort(),
        );
        source.dispose();
      });

      test("a copy already made is offered again, since the gateway may have deleted it", async () => {
        sendFiles(5);
        const sink = fakePreviewSink();
        const source = mediaSource({ previews: sink });
        await source.sync(null);
        await sink.settled();
        await new Promise((resolve) => setImmediate(resolve));
        expect(sink.offers).toHaveLength(1);
        await source.syncContent(null, { content: "pictures", signal });
        await sink.settled();
        expect(sink.offers).toHaveLength(2);
        source.dispose();
      });

      test("PDFs are read, pictures are not, and a voice clip is not transcribed", async () => {
        sendFiles(5);
        sendFiles(5, 1, PDF);
        sendFiles(5, 1, { ext: "caf", mimeType: "audio/x-caf" });
        const transcribe = vi.fn();
        extract.mockResolvedValue({ text: "Invented itinerary", truncated: false });
        const source = createSource(provider, {
          sourceId: "apple-imessage:test@icloud.com",
          providerId: "apple:test@icloud.com",
          attachmentConfig: resolveAttachmentConfig({ extractAttachments: true }),
          extractAttachment: extract,
          transcribeAudio: transcribe,
        });
        const page = await source.syncContent(null, { content: "pdfs", signal });
        expect(page.documents.map((d) => d.content)).toEqual(["Invented itinerary"]);
        expect(page.seen).toBe(1);
        expect(extract).toHaveBeenCalledTimes(1);
        expect(transcribe).not.toHaveBeenCalled();
      });

      test("a file no longer on this Mac is counted and nothing is returned for it", async () => {
        const [photo] = sendFiles(5);
        const [pdf] = sendFiles(6, 1, PDF);
        rmSync(photo!);
        rmSync(pdf!);
        const sink = fakePreviewSink();
        const source = mediaSource({ previews: sink });
        for (const content of ["pictures", "pdfs"] as const) {
          const page = await source.syncContent(null, { content, signal });
          expect(page).toMatchObject({ documents: [], seen: 1, failed: 1, hasMore: false });
        }
        expect(sink.offers).toEqual([]);
        source.dispose();
      });

      test("a long history is walked newest first and resumes from the cursor alone", async () => {
        const start = Date.UTC(2023, 0, 1, 10);
        const total = MAX_MEDIA_BACKFILL_DAYS_PER_PASS + 3;
        for (let i = 0; i < total; i++) {
          const rowId = nextRowId++;
          const path = join(mediaDir, `FILE_${rowId}.jpg`);
          writeFileSync(path, `invented file ${rowId}`);
          insertMessage(testDb, rowId, 3, {
            handleId: 3,
            date: dateToImessageNs(new Date(start + i * 86_400_000)),
            hasAttachments: true,
          });
          insertAttachment(testDb, rowId, rowId, {
            filename: path,
            mimeType: "image/jpeg",
            transferName: `FILE_${rowId}.jpg`,
            totalBytes: 2048,
          });
        }
        const before = mediaSource({ previews: fakePreviewSink() });
        const first = await before.syncContent(null, { content: "pictures", signal });
        before.dispose();
        expect(first.documents).toHaveLength(MAX_MEDIA_BACKFILL_DAYS_PER_PASS);
        expect(first.hasMore).toBe(true);

        const after = mediaSource({ previews: fakePreviewSink() });
        const second = await after.syncContent(JSON.parse(JSON.stringify(first.cursor)), {
          content: "pictures",
          signal,
        });
        after.dispose();
        expect(second.documents).toHaveLength(3);
        expect(second.hasMore).toBe(false);
        const ids = [...first.documents, ...second.documents].map((d) => d.externalId);
        expect(new Set(ids).size).toBe(total);
      });

      test("an aborted page keeps its place", async () => {
        sendFiles(5);
        const source = mediaSource({ previews: fakePreviewSink() });
        const page = await source.syncContent(
          { before: dayKey(9) },
          { content: "pictures", signal: AbortSignal.abort() },
        );
        expect(page).toMatchObject({
          documents: [],
          hasMore: true,
          cursor: { before: dayKey(9) },
        });
        source.dispose();
      });

      test("later snapshots name a PDF the resync read, which vouches for all its parts", async () => {
        const configDir = join(tmpDir, "config");
        sendFiles(5, 1, PDF);
        // Nothing could read the file the first time.
        extract.mockResolvedValue({ text: "", truncated: false, noText: true });
        const source = mediaSource({ configDir });
        let result = await source.sync(null);
        extract.mockResolvedValue({ text: "Invented clause. ".repeat(40_000), truncated: false });
        // The file is replaced by one that reads, which the next pass picks up.
        const at = new Date(Date.now() + 5000);
        const pdfPath = join(mediaDir, "FILE_100.pdf");
        writeFileSync(pdfPath, "invented file with a text layer");
        utimesSync(pdfPath, at, at);
        const page = await source.syncContent(null, { content: "pdfs", signal });
        expect(page.documents.length).toBeGreaterThan(1);

        sendText(9, "Another day");
        const named: string[] = [];
        for (let i = 0; i < 4; i++) {
          result = await source.sync(result.cursor);
          named.push(...(result.presentExternalIds ?? []));
        }
        expect(named).toContain(page.documents[0]!.externalId);
        source.dispose();
      });
    });

    describe("attachment text cache", () => {
      test("a re-rendered day reuses what its files gave instead of reading them again", async () => {
        sendFiles(5, 1, { ext: "pdf", mimeType: "application/pdf" });
        extract.mockResolvedValue({ text: "Invented itinerary for Maya Reeves", truncated: false });
        const source = mediaSource();
        const first = await source.sync(null);
        expect(children(first.documents).map((d) => d.content)).toEqual([
          "Invented itinerary for Maya Reeves",
        ]);

        sendText(5, "See you there");
        const second = await source.sync(first.cursor);
        expect(parents(second.documents)).toEqual([dayKey(5)]);
        expect(children(second.documents).map((d) => d.content)).toEqual([
          "Invented itinerary for Maya Reeves",
        ]);
        expect(extract).toHaveBeenCalledTimes(1);
        source.dispose();
      });

      test("a file whose size or mtime changed is read again", async () => {
        const [path] = sendFiles(5, 1, { ext: "pdf", mimeType: "application/pdf" });
        extract.mockResolvedValueOnce({ text: "First draft", truncated: false });
        extract.mockResolvedValueOnce({ text: "Second draft", truncated: false });
        const source = mediaSource();
        const first = await source.sync(null);

        utimesSync(path!, new Date("2024-02-01T00:00:00Z"), new Date("2024-02-01T00:00:00Z"));
        const second = await source.sync(first.cursor);
        expect(children(second.documents).map((d) => d.content)).toEqual(["Second draft"]);
        expect(extract).toHaveBeenCalledTimes(2);
        source.dispose();
      });

      test("a read that failed or is unfinished is not kept, so the next render reads again", async () => {
        sendFiles(5, 1, { ext: "pdf", mimeType: "application/pdf" });
        extract.mockRejectedValueOnce(new Error("invented parser crash"));
        extract.mockResolvedValueOnce(null);
        extract.mockResolvedValueOnce({ text: "", truncated: false, noExtractor: true });
        extract.mockResolvedValueOnce({
          text: "Native page text",
          truncated: false,
          extra: { ocrIncomplete: true },
        } satisfies ExtractionResult);
        extract.mockResolvedValue({ text: "Every page read", truncated: false });
        const source = mediaSource();
        let result = await source.sync(null);
        for (let pass = 1; pass <= 5; pass++) {
          sendText(5, `Follow-up ${pass}`);
          result = await source.sync(result.cursor);
        }
        expect(extract).toHaveBeenCalledTimes(5);
        expect(children(result.documents).map((d) => d.content)).toEqual(["Every page read"]);
        source.dispose();
      });

      test("a file's reading goes when its message or its whole day leaves Messages", async () => {
        const [dayGone] = sendFiles(6, 1, { ext: "pdf", mimeType: "application/pdf" });
        const [deleted, kept] = sendFiles(5, 2, { ext: "pdf", mimeType: "application/pdf" });
        extract.mockResolvedValue({ text: "Invented boarding pass", truncated: false });
        const source = mediaSource({ configDir: tmpDir });
        const first = await source.sync(null);
        expect(children(first.documents)).toHaveLength(3);

        // The first file's message is deleted while its day stays, and the
        // whole of the next day is deleted. The newest message stays, so the
        // source carries on from its cursor.
        for (const rowId of [100, 101]) {
          testDb.prepare("DELETE FROM message_attachment_join WHERE message_id = ?").run(rowId);
          testDb.prepare("DELETE FROM attachment WHERE ROWID = ?").run(rowId);
          testDb.prepare("DELETE FROM chat_message_join WHERE message_id = ?").run(rowId);
          testDb.prepare("DELETE FROM message WHERE ROWID = ?").run(rowId);
        }
        const second = await source.sync(first.cursor);
        expect(parents(second.documents)).toEqual([dayKey(5)]);
        source.dispose();

        const { maxTextLength } = resolveAttachmentConfig({ extractAttachments: true });
        const reading = (guid: string, path: string) => {
          const { size, mtimeMs } = statSync(path);
          return sidecar.getExtraction(guid, size, mtimeMs, maxTextLength);
        };
        const sidecar = new IMessageTranscriptCache(tmpDir);
        try {
          expect(reading("att-102", kept!)?.text).toBe("Invented boarding pass");
          expect(reading("att-101", deleted!)).toBeUndefined();
          expect(reading("att-100", dayGone!)).toBeUndefined();
        } finally {
          sidecar.close();
        }
      });

      test("a resync keeps what files gave, across source instances", async () => {
        sendFiles(5, 2);
        const first = mediaSource({ configDir: tmpDir });
        await first.sync(null);
        first.dispose();
        expect(extract).toHaveBeenCalledTimes(2);

        const second = mediaSource({ configDir: tmpDir });
        const resynced = await second.sync(null);
        expect(children(resynced.documents)).toHaveLength(2);
        expect(extract).toHaveBeenCalledTimes(2);
        second.dispose();
      });
    });

    describe("one file, one child", () => {
      test("a message joined to two chats of one conversation renders once, with one child", async () => {
        // Messages keeps a chat row per service for the same handle; a message
        // joined to both comes back from the chat join once per chat.
        insertChat(testDb, 4, CHAT, { handleIds: [3], service: "SMS" });
        sendFiles(5);
        testDb
          .prepare("INSERT INTO chat_message_join (chat_id, message_id) VALUES (?, ?)")
          .run(4, nextRowId - 1);
        sendText(5, "Sent from the trailhead");
        testDb
          .prepare("INSERT INTO chat_message_join (chat_id, message_id) VALUES (?, ?)")
          .run(4, nextRowId - 1);

        const source = mediaSource();
        const first = await source.sync(null);
        expect(parents(first.documents)).toEqual([dayKey(5)]);
        const parent = first.documents.find((d) => d.externalId === dayKey(5))!;
        expect(parent.content.split("Sent from the trailhead")).toHaveLength(2);
        expect(parent.metadata.extra?.messageCount).toBe(2);
        const photos = children(first.documents);
        expect(photos).toHaveLength(1);
        expect(photos[0]!.externalId).not.toMatch(/:1$/);
        expect(first.presentExternalIds?.sort()).toEqual(
          first.documents.map((d) => d.externalId).sort(),
        );
        expect(extract).toHaveBeenCalledTimes(1);

        const second = await source.sync(first.cursor);
        expect(second.documents).toEqual([]);
        source.dispose();
      });

      test("the same photo sent twice is two attachments, each with its own child and thumbnail", async () => {
        // Two messages, two attachment rows, identical name and size: what
        // Messages holds, so both stay, told apart by their seq.
        const at = dateToImessageNs(new Date(Date.UTC(2024, 0, 5, 10)));
        for (const rowId of [200, 201]) {
          const path = join(mediaDir, `IMG_${rowId}.HEIC`);
          writeFileSync(path, "invented identical photo");
          insertMessage(testDb, rowId, 3, {
            handleId: 3,
            date: at + (rowId - 200) * 60e9,
            hasAttachments: true,
          });
          insertAttachment(testDb, rowId, rowId, {
            filename: path,
            mimeType: "image/heic",
            transferName: "IMG_4021.HEIC",
            totalBytes: 2048,
          });
        }
        const sink = fakePreviewSink();
        const source = mediaSource({ previews: sink });
        const result = await source.sync(null);
        await sink.settled();
        await new Promise((resolve) => setImmediate(resolve));
        const photos = children(result.documents);
        expect(photos.map((d) => d.title)).toEqual(["IMG_4021.HEIC", "IMG_4021.HEIC"]);
        const ids = photos.map((d) => d.externalId).sort();
        expect(ids[1]).toBe(`${ids[0]}:1`);
        expect(new Set(photos.map((d) => d.metadata.sourceUrl)).size).toBe(2);
        expect(sink.offers.map((o) => o.externalId).sort()).toEqual(ids);
        source.dispose();
      });
    });

    describe("media backfill", () => {
      test("re-renders older days with media, newest first, a share per pass, until none are left", async () => {
        for (let day = 1; day <= 30; day++) sendFiles(day);
        const source = mediaSource();
        const legacy = await legacyCursor(source);
        expect(extract).toHaveBeenCalledTimes(30);

        const first = await source.sync(legacy);
        const newest = Array.from({ length: MAX_MEDIA_BACKFILL_DAYS_PER_PASS }, (_, i) =>
          dayKey(30 - i),
        );
        expect(parents(first.documents)).toEqual(newest);
        expect(children(first.documents)).toHaveLength(MAX_MEDIA_BACKFILL_DAYS_PER_PASS);
        expect(
          children(first.documents).every((d) =>
            newest.includes(d.metadata.extra?.parentExternalId as string),
          ),
        ).toBe(true);
        // The snapshot is unchanged, and no file is read again.
        expect(first.presentExternalIds).toBeUndefined();
        expect(extract).toHaveBeenCalledTimes(30);
        expect(backfillOf(first.cursor)).toEqual({
          version: IMESSAGE_MEDIA_RENDER_VERSION,
          before: dayKey(6),
        });

        const second = await source.sync(first.cursor);
        expect(parents(second.documents)).toEqual([5, 4, 3, 2, 1].map(dayKey));
        expect(backfillOf(second.cursor)).toEqual({ version: IMESSAGE_MEDIA_RENDER_VERSION });

        const third = await source.sync(second.cursor);
        expect(third.documents).toEqual([]);
        expect(backfillOf(third.cursor)).toEqual({ version: IMESSAGE_MEDIA_RENDER_VERSION });
        source.dispose();
      });

      test("an earlier rendering version walks again from the newest day", async () => {
        for (let day = 1; day <= 3; day++) sendFiles(day);
        const source = mediaSource();
        const { cursor } = await source.sync(null);
        const older = {
          ...(cursor as AppleIMessageSyncCursor),
          mediaBackfill: { version: IMESSAGE_MEDIA_RENDER_VERSION - 1, before: dayKey(2) },
        };
        const result = await source.sync(older);
        expect(parents(result.documents)).toEqual([3, 2, 1].map(dayKey));
        expect(backfillOf(result.cursor)).toEqual({ version: IMESSAGE_MEDIA_RENDER_VERSION });
        source.dispose();
      });

      test("a pass stops taking days once they hold enough files, but always takes one", async () => {
        const perDay = MAX_MEDIA_BACKFILL_ATTACHMENTS_PER_PASS - 10;
        for (let day = 1; day <= 3; day++) sendFiles(day, perDay);
        sendFiles(4, MAX_MEDIA_BACKFILL_ATTACHMENTS_PER_PASS * 2);
        const source = mediaSource();
        const legacy = await legacyCursor(source);

        // The largest day alone exceeds the bound, and still goes through.
        const first = await source.sync(legacy);
        expect(parents(first.documents)).toEqual([dayKey(4)]);
        const second = await source.sync(first.cursor);
        expect(parents(second.documents)).toEqual([dayKey(3), dayKey(2)]);
        const third = await source.sync(second.cursor);
        expect(parents(third.documents)).toEqual([dayKey(1)]);
        expect(backfillOf(third.cursor)).toEqual({ version: IMESSAGE_MEDIA_RENDER_VERSION });
        source.dispose();
      });

      test("a new bootstrap starts with nothing to backfill", async () => {
        for (let day = 1; day <= 3; day++) sendFiles(day);
        const source = mediaSource();
        const first = await source.sync(null);
        expect(backfillOf(first.cursor)).toEqual({ version: IMESSAGE_MEDIA_RENDER_VERSION });
        const second = await source.sync(first.cursor);
        expect(second.documents).toEqual([]);
        source.dispose();
      });

      test("new messages sync at once while the backfill is underway, which resumes on a quiet pass", async () => {
        for (let day = 1; day <= 30; day++) sendFiles(day);
        const source = mediaSource();
        const first = await source.sync(await legacyCursor(source));
        expect(backfillOf(first.cursor)?.before).toBe(dayKey(6));

        sendText(31, "Landed safely");
        const second = await source.sync(first.cursor);
        expect(parents(second.documents)).toEqual([dayKey(31)]);
        expect(second.documents[0]!.content).toContain("Landed safely");
        expect(backfillOf(second.cursor)).toEqual(backfillOf(first.cursor));

        const third = await source.sync(second.cursor);
        expect(parents(third.documents)).toEqual([5, 4, 3, 2, 1].map(dayKey));
        expect(backfillOf(third.cursor)).toEqual({ version: IMESSAGE_MEDIA_RENDER_VERSION });
        source.dispose();
      });

      test("days the backfill re-renders have their thumbnails offered", async () => {
        for (let day = 1; day <= 3; day++) sendFiles(day);
        // Synced by a collector that made no thumbnails.
        const legacy = await legacyCursor(mediaSource());
        const sink = fakePreviewSink();
        const source = mediaSource({ previews: sink });
        const result = await source.sync(legacy);
        await sink.settled();
        await new Promise((resolve) => setImmediate(resolve));
        expect(sink.offers.map((o) => o.externalId).sort()).toEqual(
          children(result.documents)
            .map((d) => d.externalId)
            .sort(),
        );
        expect(sink.offers).toHaveLength(3);
        source.dispose();
      });

      test("thumbnails switched back on are filled in for media synced while they were off", async () => {
        sendFiles(1);
        const sink = fakePreviewSink();
        const on = mediaSource({ previews: sink });
        const bootstrap = await on.sync(null);
        await sink.settled();
        await new Promise((resolve) => setImmediate(resolve));
        expect(sink.offers).toHaveLength(1);
        on.dispose();

        // Switched off: new photos sync without a thumbnail, and the cursor says so.
        const off = mediaSource({ thumbnailsSwitchedOff: true });
        sendFiles(2);
        sendFiles(3);
        const whileOff = await off.sync(bootstrap.cursor);
        expect(parents(whileOff.documents)).toEqual([dayKey(2), dayKey(3)]);
        expect((whileOff.cursor as AppleIMessageSyncCursor).thumbnailsOff).toBe(true);
        const quietOff = await off.sync(whileOff.cursor);
        expect(quietOff.documents).toEqual([]);
        expect((quietOff.cursor as AppleIMessageSyncCursor).thumbnailsOff).toBe(true);
        off.dispose();

        // Back on: the next quiet pass re-renders the media days, and only the
        // photos that have no thumbnail yet are offered.
        const again = mediaSource({ previews: sink });
        const result = await again.sync(quietOff.cursor);
        await sink.settled();
        await new Promise((resolve) => setImmediate(resolve));
        expect(parents(result.documents)).toEqual([3, 2, 1].map(dayKey));
        expect((result.cursor as AppleIMessageSyncCursor).thumbnailsOff).toBeUndefined();
        expect(backfillOf(result.cursor)).toEqual({ version: IMESSAGE_MEDIA_RENDER_VERSION });
        expect(sink.offers).toHaveLength(3);
        expect(new Set(sink.offers.map((o) => o.externalId)).size).toBe(3);

        const settled = await again.sync(result.cursor);
        expect(settled.documents).toEqual([]);
        again.dispose();
      });

      test("nothing is backfilled while attachment extraction is off", async () => {
        for (let day = 1; day <= 3; day++) sendFiles(day);
        const off = new AppleIMessageSource(provider, {
          sourceId: "apple-imessage:test@icloud.com",
          providerId: "apple:test@icloud.com",
          attachmentConfig: resolveAttachmentConfig({ extractAttachments: false }),
        });
        const legacy = await legacyCursor(off);
        const result = await off.sync(legacy);
        expect(result.documents).toEqual([]);
        expect(backfillOf(result.cursor)).toBeUndefined();
      });
    });
  });
});

describe("AppleIMessageSource write and read-state metadata", () => {
  let tmpDir: string;
  let testDb: Db;
  let provider: AppleProvider;
  let source: AppleIMessageSource;

  async function open(newerColumns: boolean) {
    tmpDir = mkdtempSync(join(tmpdir(), "apple-imessage-meta-"));
    const dbPath = join(tmpDir, "chat.db");
    testDb = createTestDb(dbPath);
    if (newerColumns) {
      for (const col of [
        "is_read INTEGER DEFAULT 0",
        "is_delivered INTEGER DEFAULT 0",
        "date_read INTEGER DEFAULT 0",
        "date_edited INTEGER DEFAULT 0",
        "date_retracted INTEGER DEFAULT 0",
      ]) {
        testDb.exec(`ALTER TABLE message ADD COLUMN ${col}`);
      }
    }
    insertHandle(testDb, 1, "+15550100001");
    insertChat(testDb, 1, "+15550100001", { style: 45, handleIds: [1] });
    provider = new AppleProvider({
      notesDbPath: join(tmpDir, "nonexistent.sqlite"),
      remindersDirPath: join(tmpDir, "nonexistent-dir"),
      imessageDbPath: dbPath,
      accountId: "test@example.com",
    });
    await provider.initialize();
    await provider.authenticate();
    source = new AppleIMessageSource(provider, {
      sourceId: "apple-imessage:test@example.com",
      providerId: "apple:test@example.com",
    });
  }

  afterEach(async () => {
    testDb.close();
    await provider.disconnect();
    rmSync(tmpDir, { recursive: true, force: true });
  });

  test("a database without the newer columns still syncs with self and chat metadata", async () => {
    await open(false);
    insertMessage(testDb, 1, 1, { text: "Are you free?", handleId: 1, guid: "guid-in" });
    insertMessage(testDb, 2, 1, {
      text: "Yes",
      isFromMe: true,
      date: DATE_2024_03_08_11AM,
      guid: "guid-out",
    });

    const result = await source.sync(null);
    expect(result.documents).toHaveLength(1);
    const extra = result.documents[0].metadata.extra!;
    expect(extra).toMatchObject({
      chatGuid: "chat-1",
      direction: "sent",
      selfMessageCount: 1,
      lastMessageFromSelf: true,
      lastIncomingMessageGuid: "guid-in",
      messageGuids: ["guid-in", "guid-out"],
    });
    expect(extra.messages).toEqual([
      { guid: "guid-in", fromSelf: false, direction: "received", handleId: "+15550100001" },
      { guid: "guid-out", fromSelf: true, direction: "sent" },
    ]);
    for (const absent of ["unreadCount", "lastReadAt", "lastSelfMessageRead"]) {
      expect(extra).not.toHaveProperty(absent);
    }
  });

  test("newer columns surface unread count, read time, edit and unsend state", async () => {
    await open(true);
    insertMessage(testDb, 1, 1, { text: "First", handleId: 1, guid: "guid-1" });
    insertMessage(testDb, 2, 1, {
      text: "Second",
      handleId: 1,
      date: DATE_2024_03_08_11AM,
      guid: "guid-2",
    });
    insertMessage(testDb, 3, 1, {
      text: "Reply",
      isFromMe: true,
      date: DATE_2024_03_08_11AM + 60_000_000_000,
      guid: "guid-3",
    });
    const readAt = DATE_2024_03_08_10AM + 5_000_000_000;
    const editedAt = DATE_2024_03_08_11AM + 120_000_000_000;
    testDb.prepare("UPDATE message SET is_read = 1, date_read = ? WHERE ROWID = 1").run(readAt);
    testDb
      .prepare(
        "UPDATE message SET is_read = 1, is_delivered = 1, date_edited = ?, date_retracted = ? WHERE ROWID = 3",
      )
      .run(editedAt, editedAt + 1_000_000_000);

    const extra = (await source.sync(null)).documents[0].metadata.extra!;
    expect(extra).toMatchObject({
      unreadCount: 1,
      lastReadAt: "2024-03-08T10:00:05.000Z",
      lastSelfMessageDelivered: true,
      lastSelfMessageRead: true,
      editedMessageCount: 1,
      retractedMessageCount: 1,
    });
    const last = (extra.messages as Record<string, unknown>[])[2];
    expect(last).toMatchObject({
      guid: "guid-3",
      fromSelf: true,
      isRead: true,
      isDelivered: true,
      dateEdited: "2024-03-08T11:02:00.000Z",
      dateRetracted: "2024-03-08T11:02:01.000Z",
    });
  });

  test("reply and thread-originator guids reach the per-message list", async () => {
    await open(true);
    insertMessage(testDb, 1, 1, { text: "Question", handleId: 1, guid: "guid-q" });
    insertMessage(testDb, 2, 1, {
      text: "Answer",
      isFromMe: true,
      date: DATE_2024_03_08_11AM,
      guid: "guid-a",
    });
    testDb
      .prepare(
        "UPDATE message SET reply_to_guid = 'guid-q', thread_originator_guid = 'guid-q' WHERE ROWID = 2",
      )
      .run();
    const extra = (await source.sync(null)).documents[0].metadata.extra!;
    expect((extra.messages as Record<string, unknown>[])[1]).toMatchObject({
      guid: "guid-a",
      replyToGuid: "guid-q",
      threadOriginatorGuid: "guid-q",
    });
  });

  test("a later read of a message re-emits its day with the new unread count", async () => {
    await open(true);
    insertMessage(testDb, 1, 1, { text: "Ping", handleId: 1, guid: "guid-1" });
    const first = await source.sync(null);
    expect(first.documents[0].metadata.extra?.unreadCount).toBe(1);

    testDb
      .prepare("UPDATE message SET is_read = 1, date_read = ? WHERE ROWID = 1")
      .run(DATE_2024_03_08_11AM);
    const second = await source.sync(first.cursor);
    const day = second.documents.find((d) => d.externalId === "+15550100001:2024-03-08");
    expect(day?.metadata.extra?.unreadCount).toBe(0);
  });

  /**
   * A cursor as a release before message state existed left it: each day
   * signature without its state part.
   */
  function preStateCursor(cursor: SyncCursor): SyncCursor {
    const current = legacySnapshot(source, testDb).daySignatures;
    const lastDaySignatures = Object.fromEntries(
      Object.entries(current).map(([key, signature]) => [key, signature.replace(/~[0-9a-f]+/, "")]),
    );
    expect(lastDaySignatures).not.toEqual(current);
    return legacyCursor(cursor, lastDaySignatures);
  }

  function seedDays(days: number): void {
    for (let i = 0; i < days; i++) {
      insertMessage(testDb, i + 1, 1, {
        text: `Day ${i}`,
        handleId: 1,
        date: dateToImessageNs(new Date(Date.UTC(2026, 0, 1 + i, 9))),
      });
    }
    testDb.prepare("UPDATE message SET is_read = 1, is_delivered = 1").run();
  }

  test("an upgraded cursor re-renders message state in bounded shares, newest first", async () => {
    await open(true);
    seedDays(203);
    const first = await source.sync(null);
    expect(first.documents).toHaveLength(203);

    const second = await source.sync(preStateCursor(first.cursor));
    expect(second.documents).toHaveLength(200);
    expect(second.documents.map((d) => d.externalId.slice(-10)).sort()[0]).toBe("2026-01-04");
    expect(second.presentExternalIds).toHaveLength(203);

    const third = await source.sync(second.cursor);
    expect(third.documents.map((d) => d.externalId.slice(-10)).sort()).toEqual([
      "2026-01-01",
      "2026-01-02",
      "2026-01-03",
    ]);

    const fourth = await source.sync(third.cursor);
    expect(fourth.documents).toEqual([]);
    expect(fourth.presentExternalIds).toBeUndefined();
    expect(dayRecords(fourth.cursor)).toEqual(dayRecords(first.cursor));
  });

  test("a message change is not held back by pending state re-renders", async () => {
    await open(true);
    seedDays(203);
    const first = await source.sync(null);
    const upgraded = preStateCursor(first.cursor);

    testDb.prepare("UPDATE message SET text = ? WHERE ROWID = 1").run("Day 0, edited");
    const second = await source.sync(upgraded);
    // The changed day is the oldest, yet it goes first; restated days fill the
    // rest of the run's share.
    expect(second.documents).toHaveLength(200);
    const oldest = second.documents.find((d) => d.externalId === "+15550100001:2026-01-01");
    expect(oldest?.content).toContain("Day 0, edited");
  });

  test("a day with no message state keeps a content-only signature", async () => {
    await open(false);
    insertMessage(testDb, 1, 1, { text: "Ping", handleId: 1 });
    testDb.exec("UPDATE chat SET guid = NULL");
    const first = await source.sync(null);
    const records = [...dayRecords(first.cursor).values()];
    expect(records).toHaveLength(1);
    expect(records[0]).toMatch(/^[0-9a-f]{8}-{8}$/);
  });

  test("an RCS conversation keeps its service", async () => {
    await open(false);
    insertMessage(testDb, 1, 1, { text: "Hi", handleId: 1, service: "RCS" });
    const doc = (await source.sync(null)).documents[0];
    expect(doc.metadata.extra?.service).toBe("RCS");
  });
});

/**
 * A long history in which many days change at once — Messages downloading or
 * offloading attachment files touches every day that holds one — must be
 * re-rendered in bounded shares across runs, end exactly where a fresh sync
 * would, and leave the collector free to do other work while it runs.
 */
describe("AppleIMessageSource rebuilds of many days", () => {
  const PEER = "+15550100001";
  const SELF = "+15550100099";
  /** More than two runs' share, so a rebuild takes three runs. */
  const DAYS = 410;
  const SELF_DAY = "2025-03-01";
  const ALL_DAYS = DAYS + 1;
  const SHARE = 200;

  let tmpDir: string;
  let filesDir: string;
  let testDb: Db;
  let provider: AppleProvider;
  const instances = new Set<AppleIMessageSource>();

  function dayDate(i: number): Date {
    return new Date(Date.UTC(2024, 0, 1 + i, 9));
  }

  function newSource(): AppleIMessageSource {
    const instance = new AppleIMessageSource(provider, {
      sourceId: "apple-imessage:test@example.com",
      providerId: "apple:test@example.com",
      attachmentConfig: resolveAttachmentConfig({ extractAttachments: true }),
      extractAttachment: ((data: Uint8Array) =>
        Promise.resolve({
          text: `Read: ${Buffer.from(data).toString()}`,
          truncated: false,
        })) as AttachmentExtractFn,
    });
    instances.add(instance);
    return instance;
  }

  /**
   * One long conversation with a file on every day and, on every third day, a
   * reaction sent two days later; plus a message to oneself whose sent and
   * received copies are joined to the same file.
   */
  function seedHistory(): void {
    insertHandle(testDb, 1, PEER);
    insertHandle(testDb, 9, SELF);
    insertChat(testDb, 1, PEER, { style: 45, handleIds: [1] });
    insertChat(testDb, 9, SELF, { style: 45, handleIds: [9] });
    let rowId = 0;
    let attId = 0;
    const seed = testDb.transaction(() => {
      for (let i = 0; i < DAYS; i++) {
        const messageRowId = ++rowId;
        insertMessage(testDb, messageRowId, 1, {
          text: `Day ${i} plans`,
          handleId: 1,
          date: dateToImessageNs(dayDate(i)),
          hasAttachments: true,
          guid: `day-${i}`,
        });
        const path = join(filesDir, `note-${i}.txt`);
        writeFileSync(path, `note ${i}`);
        insertAttachment(testDb, ++attId, messageRowId, {
          filename: path,
          mimeType: "text/plain",
          transferName: `note-${i}.txt`,
          totalBytes: readFileSync(path).length,
        });
        if (i % 3 === 0) {
          insertMessage(testDb, ++rowId, 1, {
            isFromMe: true,
            date: dateToImessageNs(new Date(dayDate(i).getTime() + 2 * 86_400_000)),
            associatedMessageGuid: `p:0/day-${i}`,
            associatedMessageType: 2000,
            guid: `reaction-${i}`,
          });
        }
      }
      const selfPath = join(filesDir, "self.md");
      writeFileSync(selfPath, "# reminders");
      const sentAt = dateToImessageNs(new Date(`${SELF_DAY}T10:00:00Z`));
      const sent = ++rowId;
      insertMessage(testDb, sent, 9, {
        text: "Notes for later",
        isFromMe: true,
        date: sentAt,
        hasAttachments: true,
        guid: "self-sent",
      });
      const received = ++rowId;
      insertMessage(testDb, received, 9, {
        text: "Notes for later",
        handleId: 9,
        date: sentAt + 2_000_000_000,
        hasAttachments: true,
        guid: "self-received",
      });
      insertAttachment(testDb, ++attId, sent, {
        filename: selfPath,
        mimeType: "text/markdown",
        transferName: "self.md",
        totalBytes: readFileSync(selfPath).length,
      });
      testDb
        .prepare("INSERT INTO message_attachment_join (message_id, attachment_id) VALUES (?, ?)")
        .run(received, attId);
    });
    seed();
  }

  /** Every attachment file rewritten in place, as a re-download leaves it. */
  function touchEveryFile(): void {
    const later = new Date(Date.now() + 60_000);
    for (let i = 0; i < DAYS; i++) utimesSync(join(filesDir, `note-${i}.txt`), later, later);
    utimesSync(join(filesDir, "self.md"), later, later);
  }

  /** What the gateway's page contract demands: no id carried twice. */
  function expectOneDocumentPerId(documents: ReadonlyArray<DocumentInput>): void {
    const ids = documents.map((d) => d.externalId);
    expect(ids.length).toBe(new Set(ids).size);
  }

  function parents(documents: ReadonlyArray<DocumentInput>): DocumentInput[] {
    return documents.filter((d) => d.metadata.documentType === "conversation");
  }

  /**
   * Pages until the cycle is complete, then runs until one renders nothing, as
   * the sync engine and the scheduler's ticks would. `latest` is what the
   * gateway ends up holding: the document written last for each id.
   */
  async function syncUntilQuiet(source: AppleIMessageSource, cursor: SyncCursor | null) {
    const runs: DocumentInput[][] = [];
    const latest = new Map<string, DocumentInput>();
    let current = cursor;
    for (let call = 0; call < 20; call++) {
      const result = await source.sync(current);
      expectOneDocumentPerId(result.documents);
      current = result.cursor;
      if (!result.hasMore && result.documents.length === 0) {
        expect(result.presentExternalIds).toBeUndefined();
        return { runs, latest, cursor: result.cursor };
      }
      runs.push(result.documents);
      for (const doc of result.documents) latest.set(doc.externalId, doc);
    }
    throw new Error("sync did not settle in 20 calls");
  }

  function byId(docs: Iterable<DocumentInput>): DocumentInput[] {
    return [...docs].sort((a, b) => a.externalId.localeCompare(b.externalId));
  }

  function signatures(cursor: SyncCursor): Map<string, string> {
    return dayRecords(cursor);
  }

  function dayKey(i: number): string {
    return `${PEER}:${dayDate(i).toISOString().slice(0, 10)}`;
  }

  beforeEach(async () => {
    tmpDir = mkdtempSync(join(tmpdir(), "apple-imessage-rebuild-"));
    filesDir = join(tmpDir, "Attachments");
    mkdirSync(filesDir);
    const dbPath = join(tmpDir, "chat.db");
    testDb = createTestDb(dbPath);
    seedHistory();
    provider = new AppleProvider({
      notesDbPath: join(tmpDir, "nonexistent.sqlite"),
      remindersDirPath: join(tmpDir, "nonexistent-dir"),
      imessageDbPath: dbPath,
      contactsDirPath: join(tmpDir, "nonexistent-address-book"),
      accountId: "test@example.com",
    });
    await provider.initialize();
    await provider.authenticate();
  });

  afterEach(async () => {
    for (const instance of instances) instance.dispose();
    instances.clear();
    testDb.close();
    await provider.disconnect();
    rmSync(tmpDir, { recursive: true, force: true });
  });

  test("a first sync over several pages renders each day once, then stays quiet", async () => {
    const { runs, latest, cursor } = await syncUntilQuiet(newSource(), null);
    // Two pages carry the messages. A day whose messages fall on both pages
    // renders on each; no day renders again once the pages are done.
    expect(runs).toHaveLength(2);
    const rendered = runs.flatMap((docs) => parents(docs).map((d) => d.externalId));
    const secondPage = new Set(parents(runs[1]).map((d) => d.externalId));
    const onBothPages = new Set(
      parents(runs[0])
        .map((d) => d.externalId)
        .filter((id) => secondPage.has(id)),
    );
    expect(rendered.length - onBothPages.size).toBe(ALL_DAYS);
    expect(onBothPages.size).toBeLessThanOrEqual(2);
    expect(parents([...latest.values()])).toHaveLength(ALL_DAYS);
    expect(signatures(cursor).size).toBe(ALL_DAYS);

    // A restarted collector — or an upgraded one — finds nothing to do.
    const after = await newSource().sync(cursor);
    expect(after.documents).toEqual([]);
    expect(after.presentExternalIds).toBeUndefined();
    expect(after.cursor).toEqual(cursor);
  }, 120_000);

  test("every file changing at once re-renders bounded shares, newest first, and ends where a fresh sync does", async () => {
    const settled = await syncUntilQuiet(newSource(), null);
    touchEveryFile();

    const { runs, latest, cursor } = await syncUntilQuiet(newSource(), settled.cursor);

    // Three runs of at most one share each, every day rendered exactly once.
    expect(runs.map((docs) => parents(docs).length)).toEqual([SHARE, SHARE, ALL_DAYS - 2 * SHARE]);
    const rendered = runs.flatMap((docs) => parents(docs).map((d) => d.externalId));
    expect(new Set(rendered).size).toBe(ALL_DAYS);
    // The first run takes the newest days.
    const firstRun = parents(runs[0])
      .map((d) => d.externalId.slice(-10))
      .sort();
    const all = rendered.map((id) => id.slice(-10)).sort();
    expect(firstRun).toEqual(all.slice(ALL_DAYS - SHARE));

    // What the gateway holds afterwards is what a fresh sync of the same
    // history writes, reactions from later days and the shared file included.
    const fresh = await syncUntilQuiet(newSource(), null);
    const held = new Map([...settled.latest, ...latest]);
    expect(byId(held.values())).toEqual(byId(fresh.latest.values()));
    expect(signatures(cursor)).toEqual(signatures(fresh.cursor));
    expect(held.get(dayKey(0))?.content).toContain("Loved");
    const selfChildren = [...held.values()].filter(
      (d) => d.metadata.documentType === "attachment" && d.title === "self.md",
    );
    expect(selfChildren).toHaveLength(1);
  }, 180_000);

  test("a cursor without day signatures renders every day once across bounded runs", async () => {
    const settled = await syncUntilQuiet(newSource(), null);
    const { dayIndex: _dayIndex, ...stripped } = settled.cursor as AppleIMessageSyncCursor;

    const { runs, cursor } = await syncUntilQuiet(newSource(), stripped);
    expect(runs.map((docs) => parents(docs).length)).toEqual([SHARE, SHARE, ALL_DAYS - 2 * SHARE]);
    const rendered = runs.flatMap((docs) => parents(docs).map((d) => d.externalId));
    expect(new Set(rendered).size).toBe(ALL_DAYS);
    expect(signatures(cursor)).toEqual(signatures(settled.cursor));
  }, 180_000);

  test("a run reads each conversation's reactions once, however many of its days it renders", async () => {
    const settled = await syncUntilQuiet(newSource(), null);
    touchEveryFile();

    const source = newSource();
    const fetchRows = vi.spyOn(
      source as unknown as { fetchMessageRows: (...args: unknown[]) => unknown },
      "fetchMessageRows",
    );
    const result = await source.sync(settled.cursor);
    expect(parents(result.documents)).toHaveLength(SHARE);
    const reactionReads = fetchRows.mock.calls.filter(([, where]) =>
      String(where).includes("associated_message_type >= 2000"),
    );
    // The long conversation's days and the note-to-self day: two conversations.
    expect(reactionReads).toHaveLength(2);

    // The next run reads them afresh: a reaction added since is not missed.
    insertMessage(testDb, 10_000, 1, {
      isFromMe: true,
      date: dateToImessageNs(new Date()),
      associatedMessageGuid: `p:0/day-${DAYS - 1}`,
      associatedMessageType: 2001,
      guid: "late-reaction",
    });
    const next = await source.sync(result.cursor);
    expect(next.documents.find((d) => d.externalId === dayKey(DAYS - 1))?.content).toContain(
      "Liked",
    );
  }, 180_000);

  test("a long rebuild gives the event loop a turn before every day it renders", async () => {
    // Without attachment extraction no day reads a file, so nothing else in
    // rendering a day waits on I/O.
    const textOnly = () => {
      const instance = new AppleIMessageSource(provider, {
        sourceId: "apple-imessage:test@example.com",
        providerId: "apple:test@example.com",
      });
      instances.add(instance);
      return instance;
    };
    const settled = await syncUntilQuiet(textOnly(), null);
    touchEveryFile();

    const source = textOnly();
    let turns = 0;
    let running = true;
    const tick = () => {
      turns++;
      if (running) setImmediate(tick);
    };
    setImmediate(tick);
    const turnsAtEachDay: number[] = [];
    type DayReader = { fetchRenderableRowsForDay: (...args: unknown[]) => unknown };
    const readDay = (AppleIMessageSource.prototype as unknown as DayReader)
      .fetchRenderableRowsForDay;
    vi.spyOn(source as unknown as DayReader, "fetchRenderableRowsForDay").mockImplementation(
      function (this: unknown, ...args: unknown[]) {
        turnsAtEachDay.push(turns);
        return readDay.apply(this, args);
      },
    );
    try {
      await source.sync(settled.cursor);
    } finally {
      running = false;
    }
    expect(turnsAtEachDay.length).toBeGreaterThanOrEqual(SHARE);
    for (let i = 1; i < turnsAtEachDay.length; i++) {
      expect(turnsAtEachDay[i]).toBeGreaterThan(turnsAtEachDay[i - 1]);
    }
  }, 120_000);
});
