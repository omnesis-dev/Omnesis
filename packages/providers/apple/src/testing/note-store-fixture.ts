// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** A Notes container on disk: a NoteStore.sqlite with attachment rows, and the folders of files. */

import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { gzipSync } from "node:zlib";
import Database from "better-sqlite3";

export const ACCOUNT = "AAAAAAAA-0000-4000-8000-000000000001";
const ATTACHMENT_ENTITY = 5;
const MEDIA_ENTITY = 11;

function varint(value: number): Buffer {
  const bytes: number[] = [];
  while (value > 0x7f) {
    bytes.push((value & 0x7f) | 0x80);
    value >>>= 7;
  }
  return Buffer.from([...bytes, value]);
}

/** A varint field. */
export function int(field: number, value: number): Buffer {
  return Buffer.concat([varint(field << 3), varint(value)]);
}

/** A length-delimited field holding text, bytes or nested fields. */
export function msg(field: number, ...parts: (Buffer | string)[]): Buffer {
  const body = Buffer.concat(parts.map((p) => (typeof p === "string" ? Buffer.from(p) : p)));
  return Buffer.concat([varint((field << 3) | 2), varint(body.length), body]);
}

/** A 64-bit floating point field. */
export function double(field: number, value: number): Buffer {
  const bytes = Buffer.alloc(8);
  bytes.writeDoubleLE(value);
  return Buffer.concat([varint((field << 3) | 1), bytes]);
}

/** A note body whose last line shows the given attachments. */
function noteBody(title: string, body: string, attachmentIds: string[]): Buffer {
  const before = `${title}\n${body}\n`;
  const text = `${before}${"\ufffc".repeat(attachmentIds.length)}\n`;
  const note = Buffer.concat([
    msg(2, text),
    msg(5, int(1, before.length)),
    ...attachmentIds.map((id) => msg(5, int(1, 1), msg(12, msg(1, id)))),
    msg(5, int(1, 1)),
  ]);
  return gzipSync(msg(2, msg(3, note)));
}

/**
 * A recording's stored transcript: takes of words with their times, listed in
 * the order given.
 */
export function transcriptBlob(takes: { text: string; at: number }[][]): Buffer {
  const keys = ["fragments", "transcript", "text", "timestamp", "self", "doubleValue"];
  const types = [
    "com.apple.notes.ICTTAudioRecording",
    "com.apple.notes.ICTTAudioRecording.Fragment",
    "com.apple.notes.ICTTTranscriptSegment",
    "com.apple.CRDT.NSString",
    "com.apple.CRDT.NSNumber",
  ];
  const objects: Buffer[] = [Buffer.alloc(0)];
  const add = (object: Buffer): number => objects.push(msg(3, object)) - 1;
  const ref = (field: number, index: number): Buffer => msg(field, int(6, index));
  const map = (type: number, ...fields: [number, Buffer][]): Buffer =>
    msg(13, int(1, type), ...fields.map(([key, value]) => msg(3, int(1, key), value)));
  const register = (index: number): number => add(msg(1, ref(2, index)));

  const fragments = takes.map((words) => {
    const members = words.map(({ text, at }) => {
      const word = register(add(map(3, [4, msg(2, msg(4, text))])));
      const time = register(add(map(4, [5, msg(2, double(3, at))])));
      return msg(1, ref(2, add(map(2, [2, ref(2, word)], [3, ref(2, time)]))));
    });
    return add(map(1, [1, ref(2, add(msg(15, msg(2, ...members))))]));
  });
  const list = add(msg(5, ...fragments.map((index) => msg(1, ref(2, index)))));
  objects[0] = msg(3, map(0, [0, ref(2, list)]));
  return Buffer.concat([...objects, ...keys.map((k) => msg(4, k)), ...types.map((t) => msg(5, t))]);
}

export interface AttachmentRowInput {
  pk: number;
  id: string;
  uti: string;
  note?: number;
  parent?: number;
  title?: string;
  media?: { pk: number; id: string; filename: string; generation?: string };
  pdfGeneration?: string;
  imageGeneration?: string;
  transcript?: Buffer;
  locked?: boolean;
}

export class NoteStoreFixture {
  readonly dir = mkdtempSync(join(tmpdir(), "omnesis-note-store-"));
  readonly dbPath = join(this.dir, "NoteStore.sqlite");
  readonly db: Database.Database;

  /** `legacy` leaves out the columns only newer systems have. */
  constructor({ legacy = false }: { legacy?: boolean } = {}) {
    this.db = new Database(this.dbPath);
    const newer = `ZPARENTATTACHMENT INTEGER, ZUSERTITLE TEXT, ZGENERATION1 TEXT,
      ZFALLBACKPDFGENERATION TEXT, ZFALLBACKIMAGEGENERATION TEXT, ZMERGEABLEDATA1 BLOB,`;
    this.db.exec(`
      CREATE TABLE Z_PRIMARYKEY (Z_ENT INTEGER PRIMARY KEY, Z_NAME TEXT);
      INSERT INTO Z_PRIMARYKEY VALUES (${ATTACHMENT_ENTITY}, 'ICAttachment'), (${MEDIA_ENTITY}, 'ICMedia');
      CREATE TABLE ZICCLOUDSYNCINGOBJECT (
        Z_PK INTEGER PRIMARY KEY, Z_ENT INTEGER, ZIDENTIFIER TEXT,
        ZTITLE1 TEXT, ZSNIPPET TEXT, ZCREATIONDATE3 REAL, ZMODIFICATIONDATE1 REAL,
        ZISPASSWORDPROTECTED INTEGER, ZISPINNED INTEGER, ZMARKEDFORDELETION INTEGER,
        ZFOLDER INTEGER, ZACCOUNT2 INTEGER, ZNOTEDATA INTEGER, ZTITLE2 TEXT, ZNAME TEXT,
        ${legacy ? "" : newer}
        ZTYPEUTI TEXT, ZNOTE INTEGER, ZMEDIA INTEGER, ZFILENAME TEXT
      );
      CREATE TABLE ZICNOTEDATA (Z_PK INTEGER PRIMARY KEY, ZNOTE INTEGER, ZDATA BLOB);
      INSERT INTO ZICCLOUDSYNCINGOBJECT (Z_PK, Z_ENT, ZIDENTIFIER, ZNAME) VALUES (9000, 14, '${ACCOUNT}', 'iCloud');
    `);
  }

  private insert(row: Record<string, unknown>): void {
    const set = Object.entries(row).filter(([, value]) => value !== undefined);
    this.db
      .prepare(
        `INSERT INTO ZICCLOUDSYNCINGOBJECT (${set.map(([k]) => k).join(",")}) VALUES (${set.map(() => "?").join(",")})`,
      )
      .run(...set.map(([, value]) => value));
  }

  note(pk: number, id: string, modified: number, shows: string[] = [], locked = false): void {
    const title = `Title of ${id}`;
    this.insert({
      Z_PK: pk,
      Z_ENT: 12,
      ZIDENTIFIER: id,
      ZTITLE1: title,
      ZCREATIONDATE3: modified,
      ZMODIFICATIONDATE1: modified,
      ZACCOUNT2: 9000,
      ZNOTEDATA: pk + 5000,
      ZISPASSWORDPROTECTED: locked ? 1 : 0,
    });
    this.db
      .prepare("INSERT INTO ZICNOTEDATA VALUES (?, ?, ?)")
      .run(pk + 5000, pk, locked ? null : noteBody(title, "Some text.", shows));
  }

  attach(row: AttachmentRowInput): void {
    if (row.media) {
      this.insert({
        Z_PK: row.media.pk,
        Z_ENT: MEDIA_ENTITY,
        ZIDENTIFIER: row.media.id,
        ZFILENAME: row.media.filename,
        ZGENERATION1: row.media.generation,
      });
    }
    this.insert({
      Z_PK: row.pk,
      Z_ENT: ATTACHMENT_ENTITY,
      ZIDENTIFIER: row.id,
      ZTYPEUTI: row.uti,
      ZNOTE: row.note,
      ZPARENTATTACHMENT: row.parent,
      ZUSERTITLE: row.title,
      ZMEDIA: row.media?.pk,
      ZFALLBACKPDFGENERATION: row.pdfGeneration,
      ZFALLBACKIMAGEGENERATION: row.imageGeneration,
      ZMERGEABLEDATA1: row.transcript,
      ZISPASSWORDPROTECTED: row.locked ? 1 : undefined,
    });
  }

  run(sql: string): void {
    this.db.exec(sql);
  }

  /** Put a file in the account's folder, or at the container's root for a path starting with `/`. */
  file(path: string, content: string): string {
    const full = path.startsWith("/")
      ? join(this.dir, path)
      : join(this.dir, "Accounts", ACCOUNT, path);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content);
    return full;
  }
}
