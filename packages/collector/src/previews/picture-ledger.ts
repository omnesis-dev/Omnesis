// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * What was decided about each picture one source found.
 *
 * A source hands over the same picture whenever it renders the item that
 * carries it, so this remembers, per document id, the file's hash, whether it
 * was worth keeping, whether its document stands without text, and whether
 * the gateway has its small copy. An unchanged picture whose copy is stored
 * is then neither decoded nor sent again.
 *
 * It also counts the decodes of a file that began and never ended, which is
 * how a picture that brings the process down is recognised after a restart.
 *
 * It holds no image and no name: document ids, hashes and flags. Everything
 * in it can be worked out again from the pictures, so a damaged file is
 * replaced by an empty one.
 */

import { chmodSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";

export type PictureVerdict = "kept" | "decorative" | "repeated";
/** `wanted` is a copy the gateway does not have; `refused` one it never will. */
export type PictureCopyState = "wanted" | "stored" | "refused";

export interface PictureRecord {
  externalId: string;
  contentHash: string;
  verdict: PictureVerdict;
  /** Its document holds a description instead of text. */
  described: boolean;
  copy: PictureCopyState;
}

interface Row {
  external_id: string;
  content_hash: string;
  verdict: PictureVerdict;
  described: number;
  copy: PictureCopyState;
}

/** Whether an error says the ledger's file itself is damaged, not merely busy or out of room. */
export function isDamagedLedger(err: unknown): boolean {
  const code = (err as { errcode?: unknown } | null)?.errcode;
  if (typeof code !== "number") return false;
  // SQLITE_CORRUPT and SQLITE_NOTADB, whatever the extended part says.
  return (code & 0xff) === 11 || (code & 0xff) === 26;
}

export class PictureLedger {
  private readonly db: DatabaseSync;

  /** Opens (and creates) the ledger at `path`; `:memory:` keeps it for the process only. */
  constructor(path: string) {
    const onDisk = path !== ":memory:";
    if (onDisk) mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(path);
    try {
      if (onDisk) chmodSync(path, 0o600);
      this.db.exec(`
        PRAGMA journal_mode = WAL;
        PRAGMA synchronous = NORMAL;
        CREATE TABLE IF NOT EXISTS pictures (
          external_id TEXT PRIMARY KEY,
          content_hash TEXT NOT NULL,
          verdict TEXT NOT NULL,
          described INTEGER NOT NULL,
          copy TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS pictures_content ON pictures(content_hash, verdict);
        CREATE TABLE IF NOT EXISTS unfinished_decodes (
          content_hash TEXT PRIMARY KEY,
          attempts INTEGER NOT NULL
        );
      `);
    } catch (err) {
      this.db.close();
      throw err;
    }
  }

  get(externalId: string): PictureRecord | undefined {
    const row = this.db.prepare("SELECT * FROM pictures WHERE external_id = ?").get(externalId) as
      Row | undefined;
    return row
      ? {
          externalId: row.external_id,
          contentHash: row.content_hash,
          verdict: row.verdict,
          described: row.described === 1,
          copy: row.copy,
        }
      : undefined;
  }

  put(record: PictureRecord): void {
    this.db
      .prepare(
        `INSERT INTO pictures (external_id, content_hash, verdict, described, copy)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(external_id) DO UPDATE SET
           content_hash = excluded.content_hash,
           verdict = excluded.verdict,
           described = excluded.described,
           copy = excluded.copy`,
      )
      .run(
        record.externalId,
        record.contentHash,
        record.verdict,
        record.described ? 1 : 0,
        record.copy,
      );
  }

  /** Documents other than `externalId` that keep this same file, at most `limit` of them. */
  keptElsewhere(contentHash: string, externalId: string, limit: number): string[] {
    const rows = this.db
      .prepare(
        `SELECT external_id FROM pictures
         WHERE content_hash = ? AND verdict = 'kept' AND external_id <> ? LIMIT ?`,
      )
      .all(contentHash, externalId, limit) as { external_id: string }[];
    return rows.map((row) => row.external_id);
  }

  /** Decodes of this file that began and never ended. */
  unfinishedDecodes(contentHash: string): number {
    const row = this.db
      .prepare("SELECT attempts FROM unfinished_decodes WHERE content_hash = ?")
      .get(contentHash) as { attempts: number } | undefined;
    return row?.attempts ?? 0;
  }

  decodeStarted(contentHash: string): void {
    this.db
      .prepare(
        `INSERT INTO unfinished_decodes (content_hash, attempts) VALUES (?, 1)
         ON CONFLICT(content_hash) DO UPDATE SET attempts = attempts + 1`,
      )
      .run(contentHash);
  }

  decodeEnded(contentHash: string): void {
    this.db.prepare("DELETE FROM unfinished_decodes WHERE content_hash = ?").run(contentHash);
  }

  /** Record what became of a copy, unless the document's file has changed since. */
  settle(externalId: string, contentHash: string, copy: PictureCopyState): void {
    this.db
      .prepare("UPDATE pictures SET copy = ? WHERE external_id = ? AND content_hash = ?")
      .run(copy, externalId, contentHash);
  }

  forget(externalId: string): void {
    this.db.prepare("DELETE FROM pictures WHERE external_id = ?").run(externalId);
  }

  /**
   * The source starts from no cursor: every copy is to be sent again. What
   * was decided about each picture stands, so a source that renders an item
   * before it has fetched its picture again still knows it had a document.
   * A picture that was given up on is tried again.
   */
  wantAllCopies(): void {
    this.db.exec("UPDATE pictures SET copy = 'wanted'; DELETE FROM unfinished_decodes;");
  }

  close(): void {
    this.db.close();
  }
}
