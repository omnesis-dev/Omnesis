// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { resolveAttachmentConfig, type AttachmentExtractFn } from "@omnesis/core";
import { canDenyFixtureReads, setFixtureMode } from "@omnesis/source-sdk/testing";
import { MAX_ATTACHMENTS_PER_SYNC } from "./attachment-files.js";
import { AppleRemindersSource } from "./reminders.js";
import { appleRemindersStateSpec } from "./state.js";

const IMAGE = 25;
const URL = 26;
const FILE = 24;
const hex = (n: number) => n.toString(16).toUpperCase().padStart(32, "0");
const sha = (n: number) => n.toString(16).padStart(128, "a");

describe("files in Apple Reminders", () => {
  let dir: string;
  let filesDir: string;
  let db: Database.Database;
  let extract: ReturnType<typeof vi.fn<AttachmentExtractFn>>;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "omnesis-reminder-files-"));
    mkdirSync(join(dir, "Stores"));
    filesDir = join(dir, "Files", "Account-AAAAAAAA-0000-4000-8000-000000000001", "Attachments");
    mkdirSync(filesDir, { recursive: true });
    db = new Database(join(dir, "Stores", "Data-1.sqlite"));
    db.exec(`
      CREATE TABLE Z_PRIMARYKEY (Z_ENT INTEGER PRIMARY KEY, Z_NAME TEXT);
      INSERT INTO Z_PRIMARYKEY VALUES
        (${FILE}, 'REMCDFileAttachment'), (${IMAGE}, 'REMCDImageAttachment'), (${URL}, 'REMCDURLAttachment');
      CREATE TABLE ZREMCDBASELIST (Z_PK INTEGER PRIMARY KEY, ZNAME TEXT);
      CREATE TABLE ZREMCDREMINDER (
        Z_PK INTEGER PRIMARY KEY, ZIDENTIFIER BLOB, ZTITLE TEXT, ZNOTES TEXT,
        ZCOMPLETED INTEGER DEFAULT 0, ZFLAGGED INTEGER DEFAULT 0, ZPRIORITY INTEGER DEFAULT 0,
        ZCREATIONDATE REAL, ZLASTMODIFIEDDATE REAL, ZDUEDATE REAL, ZCOMPLETIONDATE REAL,
        ZALLDAY INTEGER DEFAULT 0, ZMARKEDFORDELETION INTEGER DEFAULT 0, ZLIST INTEGER
      );
      CREATE TABLE ZREMCDOBJECT (
        Z_PK INTEGER PRIMARY KEY, Z_ENT INTEGER, ZIDENTIFIER BLOB, ZMARKEDFORDELETION INTEGER,
        ZREMINDER INTEGER, ZREMINDER2 INTEGER, ZFILENAME TEXT, ZUTI TEXT, ZSHA512SUM TEXT,
        ZFILESIZE INTEGER
      );
    `);
    extract = vi.fn<AttachmentExtractFn>(async (data) => ({
      text: Buffer.from(data).toString(),
      truncated: false,
    }));
  });
  afterEach(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  function source(reads = true) {
    return new AppleRemindersSource(db, {
      sourceId: "apple-reminders:tester@example.com",
      providerId: "apple:tester@example.com",
      dbPath: join(dir, "Stores", "Data-1.sqlite"),
      ...(reads
        ? {
            attachments: {
              config: resolveAttachmentConfig({}, { defaultEnabled: true }),
              extractAttachment: extract,
            },
          }
        : {}),
    });
  }

  function reminder(n: number): void {
    db.prepare(
      `INSERT INTO ZREMCDREMINDER (Z_PK, ZIDENTIFIER, ZTITLE, ZCREATIONDATE, ZLASTMODIFIEDDATE)
       VALUES (?, ?, ?, ?, ?)`,
    ).run(n, Buffer.from(hex(n), "hex"), `Reminder ${n}`, 1000 + n, 1000 + n);
  }

  function attach(n: number, to: number, opts: { entity?: number; name?: string } = {}): void {
    const { entity = IMAGE, name = `photo-${n}.jpg` } = opts;
    db.prepare(
      `INSERT INTO ZREMCDOBJECT (Z_PK, Z_ENT, ZIDENTIFIER, ZREMINDER2, ZFILENAME, ZUTI, ZSHA512SUM, ZFILESIZE)
       VALUES (?, ?, ?, ?, ?, ?, ?, 2048)`,
    ).run(n, entity, Buffer.from(hex(n), "hex"), to, name, "public.jpeg", sha(n).toUpperCase());
  }

  const download = (n: number, content = `Text ${n}`) =>
    writeFileSync(join(filesDir, `${sha(n)}.jpg`), content);
  const attachmentId = (to: number, n: number) => `${hex(to)}/att/${hex(n)}`;

  test("a picture becomes a document of its reminder, which lists it", async () => {
    reminder(1);
    attach(50, 1);
    download(50);
    const result = await source().sync(null);

    expect(result.documents.map((d) => d.externalId)).toEqual([hex(1), attachmentId(1, 50)]);
    expect(result.documents[0].content).toContain("**Attachments:** photo-50.jpg (JPEG, 2KB)");
    expect(result.documents[0].metadata.extra?.attachments).toEqual([
      { filename: "photo-50.jpg", mimeType: "image/jpeg", size: 2048, attachmentId: hex(50) },
    ]);
    expect(result.documents[1]).toMatchObject({ title: "photo-50.jpg", content: "Text 50" });
    expect(appleRemindersStateSpec.decode(result.cursor)).toEqual(result.cursor);

    const again = await source().sync(result.cursor);
    expect(again.documents).toEqual([]);
    expect(extract).toHaveBeenCalledTimes(1);
  });

  test("links are not files", async () => {
    reminder(1);
    attach(50, 1, { entity: URL });
    const result = await source().sync(null);
    expect(result.documents[0].metadata.extra).not.toHaveProperty("attachments");
  });

  test("a file that arrives later is read, and one that leaves this Mac deletes nothing", async () => {
    reminder(1);
    attach(50, 1);
    const first = await source().sync(null);
    expect(first.documents).toHaveLength(1);

    download(50);
    const second = await source().sync(first.cursor);
    expect(second.documents.map((d) => d.externalId)).toEqual([hex(1), attachmentId(1, 50)]);

    rmSync(join(filesDir, `${sha(50)}.jpg`));
    const third = await source().sync(second.cursor);
    expect(third.documents).toEqual([]);
    expect(third.deletedExternalIds).toEqual([]);
  });

  test("an attachment taken off a live reminder is deleted; a deleted reminder takes its own", async () => {
    for (const n of [1, 2]) {
      reminder(n);
      attach(50 + n, n, { entity: FILE });
      download(50 + n);
    }
    const first = await source().sync(null);
    expect(first.documents).toHaveLength(4);

    db.exec("UPDATE ZREMCDOBJECT SET ZMARKEDFORDELETION = 1 WHERE Z_PK = 51");
    db.exec(
      "UPDATE ZREMCDREMINDER SET ZMARKEDFORDELETION = 1, ZLASTMODIFIEDDATE = 2000 WHERE Z_PK = 2",
    );
    const second = await source().sync(first.cursor);
    expect(second.deletedExternalIds).toEqual([hex(2), attachmentId(1, 51)]);
    expect(second.cursor.attachments).toBeUndefined();
  });

  test("attachments whose reminder cannot be told delete nothing", async () => {
    reminder(1);
    attach(50, 1);
    download(50);
    const first = await source().sync(null);
    db.exec("ALTER TABLE ZREMCDOBJECT RENAME COLUMN ZREMINDER2 TO ZOWNER");
    const second = await source().sync(first.cursor);
    expect(second.deletedExternalIds).toEqual([]);
    expect(second.cursor.attachments).toEqual(first.cursor.attachments);
  });

  test("reminders indexed earlier get their files after an upgrade, a bounded number per sync", async () => {
    for (let n = 1; n <= MAX_ATTACHMENTS_PER_SYNC + 3; n++) {
      reminder(n);
      attach(500 + n, n);
      download(500 + n);
    }
    const before = await source(false).sync(null);
    expect(before.cursor).not.toHaveProperty("attachments");
    expect(before.documents[0].content).toBe("# Reminder 1");

    const first = await source().sync(before.cursor);
    expect(first.documents).toHaveLength(2 * MAX_ATTACHMENTS_PER_SYNC);
    const second = await source().sync(first.cursor);
    expect(second.documents).toHaveLength(6);
  });

  test.skipIf(!canDenyFixtureReads)("a folder macOS refuses to list is reported", async () => {
    reminder(1);
    attach(50, 1);
    download(50);
    setFixtureMode(filesDir, 0o000);
    try {
      const result = await source().sync(null);
      expect(result.documents).toHaveLength(1);
      expect(result.issues).toMatchObject([{ code: "attachments-unreadable", count: 1 }]);
    } finally {
      setFixtureMode(filesDir, 0o700);
    }
  });
});
