// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { assertNever, attachmentDocumentIds } from "@omnesis/core";
import { queueShareSummary } from "../brain/note-agent/storage.js";
import {
  getNoteEntry,
  updateNoteEntryText,
  insertNoteEntry,
  type NoteEntry,
} from "../sources/omnesis-notes/storage.js";
import { linkShareItems } from "./containment.js";
import type Database from "better-sqlite3";
import type { ShareItem } from "../http/schemas/notes.js";

type Db = Database.Database;
type Outcome = "ready" | "partial" | "no-text" | "failed" | "unavailable" | "blocked";
export interface Result {
  status: Outcome;
  text: string;
  title?: string;
  pages?: number;
  extra?: Record<string, unknown>;
  fetchedAt?: string;
  refreshState?: "updated" | "unchanged" | "failed";
}
export interface NewItem {
  item: ShareItem;
  key: string;
  name: string;
  mimeType: string;
  size: number;
  secret?: string;
  original?: Uint8Array;
}
export interface StoredItem {
  key: string;
  noteId: string;
  position: number;
  day: string;
  capturedAt: string;
  name: string;
  mimeType: string;
  size: number;
  item: ShareItem;
  /** The key of the staged upload while pending, then of the staged small copy. */
  secret: string | null;
  hasOriginal: boolean;
  result: Result | null;
  pending: boolean;
  dirty: number;
  revision: number;
}
export type ShareWrite =
  | { op: "capture"; appendTo?: string; entry: NoteEntry; digest: string; items: NewItem[] }
  /** `copySecret` opens the staged small copy, for a picture that has one. */
  | { op: "finish"; key: string; revision: number; result: Result; copySecret?: string }
  | { op: "refresh"; key: string; revision: number; item: ShareItem }
  | { op: "link"; keys: string[] }
  | { op: "projected"; key: string; revision: number }
  | { op: "removed"; key: string };

export function createShareTables(db: Db): void {
  db.exec(`
 CREATE TABLE IF NOT EXISTS note_shares(
   operation_id TEXT PRIMARY KEY, note_id TEXT REFERENCES note_entries(id) ON DELETE SET NULL,
   digest TEXT
 );
 CREATE INDEX IF NOT EXISTS idx_note_shares_note ON note_shares(note_id);
 CREATE TRIGGER IF NOT EXISTS note_share_forget AFTER UPDATE OF note_id ON note_shares WHEN NEW.note_id IS NULL BEGIN
   UPDATE note_shares SET digest=NULL WHERE operation_id=NEW.operation_id;
 END;
 CREATE TABLE IF NOT EXISTS note_share_items(
   item_key TEXT PRIMARY KEY, note_id TEXT NOT NULL REFERENCES note_entries(id) ON DELETE CASCADE,
   position INTEGER NOT NULL, day TEXT NOT NULL, captured_at TEXT NOT NULL,
   name TEXT NOT NULL, mime_type TEXT NOT NULL, size INTEGER NOT NULL,
   item TEXT NOT NULL, secret TEXT, original BLOB, result TEXT,
   pending INTEGER NOT NULL DEFAULT 1, dirty INTEGER NOT NULL DEFAULT 0,
   revision INTEGER NOT NULL DEFAULT 0,
   UNIQUE(note_id,position)
 );
 CREATE INDEX IF NOT EXISTS idx_note_share_queue ON note_share_items(pending,dirty) WHERE pending=1 OR dirty=1;
 CREATE INDEX IF NOT EXISTS idx_note_share_day ON note_share_items(day);
 CREATE TABLE IF NOT EXISTS note_share_removed(item_key TEXT PRIMARY KEY,day TEXT NOT NULL);
 CREATE TRIGGER IF NOT EXISTS note_share_remove AFTER DELETE ON note_share_items BEGIN
   INSERT OR IGNORE INTO note_share_removed(item_key,day) VALUES(OLD.item_key,OLD.day);
 END;
 `);
}

// The parent and all ordered items become visible together. A new UUID for
// each child fences a late finish even if a deleted note ID is reused.
export function writeShare(db: Db, change: ShareWrite): boolean {
  switch (change.op) {
    case "capture":
      return db.transaction(() => {
        const { entry, appendTo } = change;
        const id = appendTo ?? entry.id;
        if (db.prepare("SELECT 1 FROM note_shares WHERE operation_id=?").get(entry.id))
          return false;
        let base = 0;
        let day = entry.day;
        if (appendTo) {
          const target = getNoteEntry(db, id);
          if (
            !target ||
            !db.prepare("SELECT 1 FROM note_shares WHERE operation_id=? AND note_id=?").get(id, id)
          )
            return false;
          day = target.day;
          base = db
            .prepare<[string], { n: number }>(
              "SELECT count(*) AS n FROM note_share_items WHERE note_id=?",
            )
            .get(id)!.n;
          if (base + change.items.length > 16) return false;
          if (entry.fromOwner) {
            // Only replace the untouched, server-generated placeholder. Later
            // edits may have revoked provenance and must never be promoted.
            const placeholder =
              target.updatedAt === target.capturedAt && isSharePlaceholder(target.text);
            if (placeholder) db.prepare("UPDATE note_entries SET from_owner=1 WHERE id=?").run(id);
            const next = !placeholder ? target.text + "\n\n" + entry.text : entry.text;
            if (next.length > 8192) return false;
            updateNoteEntryText(db, id, next, entry.receivedAt!, {
              owner: true,
              enabled: !entry.noteAgentOff,
            });
          }
        } else {
          if (!insertNoteEntry(db, entry)) return false;
          if (!entry.fromOwner && !entry.noteAgentOff) {
            queueShareSummary(db, id, Date.parse(entry.receivedAt ?? entry.capturedAt));
          }
        }
        db.prepare("INSERT INTO note_shares(operation_id,note_id,digest) VALUES(?,?,?)").run(
          entry.id,
          id,
          change.digest,
        );
        const add = db.prepare(`INSERT INTO note_share_items
   (item_key,note_id,position,day,captured_at,name,mime_type,size,item,secret,original)
   VALUES(?,?,?,?,?,?,?,?,?,?,?)`);
        change.items.forEach((row, i) =>
          add.run(
            row.key,
            id,
            base + i,
            day,
            change.entry.capturedAt,
            row.name,
            row.mimeType,
            row.size,
            JSON.stringify(row.item),
            row.secret ?? null,
            row.original ?? null,
          ),
        );
        return true;
      })();
    case "finish":
      return (
        db
          .prepare(
            "UPDATE note_share_items SET result=?,pending=0,dirty=1,secret=? WHERE item_key=? AND revision=? AND pending=1",
          )
          .run(
            JSON.stringify(change.result),
            change.copySecret ?? null,
            change.key,
            change.revision,
          ).changes === 1
      );
    case "refresh":
      return (
        db
          .prepare(
            "UPDATE note_share_items SET item=?,pending=1,revision=revision+1 WHERE item_key=? AND revision=? AND pending=0",
          )
          .run(JSON.stringify(change.item), change.key, change.revision).changes === 1
      );
    case "link":
      return linkShareItems(db, change.keys);
    case "projected":
      return db.transaction(() => {
        const accepted =
          db
            .prepare(
              "UPDATE note_share_items SET dirty=0,secret=NULL WHERE item_key=? AND revision=?",
            )
            .run(change.key, change.revision).changes === 1;
        if (accepted) linkShareItems(db, [change.key]);
        return accepted;
      })();
    case "removed":
      return (
        db.prepare("DELETE FROM note_share_removed WHERE item_key=?").run(change.key).changes === 1
      );
    default:
      return assertNever(change);
  }
}

const select = `SELECT item_key AS key,note_id AS noteId,position,day,captured_at AS capturedAt,
 name,mime_type AS mimeType,size,item,secret,original IS NOT NULL AS hasOriginal,result,pending,dirty,revision FROM note_share_items`;
type Row = Omit<StoredItem, "item" | "result" | "hasOriginal" | "pending"> & {
  item: string;
  result: string | null;
  hasOriginal: number;
  pending: number;
};
function decode(row: Row): StoredItem {
  return {
    ...row,
    item: JSON.parse(row.item) as ShareItem,
    result: row.result ? (JSON.parse(row.result) as Result) : null,
    hasOriginal: !!row.hasOriginal,
    pending: !!row.pending,
  };
}
export function readItems(db: Db, id: string): StoredItem[] {
  return db
    .prepare<[string], Row>(select + " WHERE note_id=? ORDER BY position")
    .all(id)
    .map(decode);
}
export function nextItem(db: Db, deferred: string[] = []): StoredItem | undefined {
  const row = db
    .prepare<[string], Row>(
      select +
        " WHERE (pending=1 OR dirty=1) AND item_key NOT IN (SELECT value FROM json_each(?)) ORDER BY pending,dirty LIMIT 1",
    )
    .get(JSON.stringify(deferred));
  return row && decode(row);
}
export function nextRemoval(db: Db, deferred: string[] = []) {
  return db
    .prepare<[string], { key: string; day: string }>(
      "SELECT item_key AS key,day FROM note_share_removed WHERE item_key NOT IN (SELECT value FROM json_each(?)) LIMIT 1",
    )
    .get(JSON.stringify(deferred));
}
export function readOriginal(db: Db, key: string) {
  return db
    .prepare<[string], { original: Buffer | null }>(
      "SELECT original FROM note_share_items WHERE item_key=?",
    )
    .get(key)?.original;
}
export function shareDigest(db: Db, id: string) {
  return db
    .prepare<[string], { digest: string }>(
      "SELECT digest FROM note_shares WHERE operation_id=? AND note_id IS NOT NULL",
    )
    .get(id)?.digest;
}

// Small marker rows only. Never pull the original or transcript into a
// day projection.
export function dayAttachments(db: Db, day: string) {
  return db
    .prepare<
      [string],
      {
        attachmentId: string;
        filename: string;
        mimeType: string;
        size: number;
        noteId: string;
        extracted: number;
      }
    >(
      `SELECT item_key AS attachmentId,name AS filename,mime_type AS mimeType,size,note_id AS noteId,
   CASE WHEN pending=0 AND json_extract(result,'$.status') IN ('ready','partial') THEN 1 ELSE 0 END AS extracted
   FROM note_share_items WHERE day=? ORDER BY captured_at,note_id,position`,
    )
    .all(day)
    .map(({ extracted, ...item }) => ({ ...item, extracted: !!extracted }));
}

export function shareExternalId(row: { day: string; key: string }) {
  return attachmentDocumentIds(row.day, row.key)[0]!;
}

export function shareDocumentId(db: Db, row: StoredItem) {
  return db
    .prepare<[string], { id: string }>(
      "SELECT id FROM documents WHERE provider_id='system' AND source_id='omnesis-notes' AND external_id=?",
    )
    .get(shareExternalId(row))?.id;
}

export function isSharePlaceholder(text: string) {
  return /^Shared (?:item|\d+ items)$/.test(text);
}
