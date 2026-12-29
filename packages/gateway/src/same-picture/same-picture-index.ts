// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Which kept pictures are the same one, in the preview store's file, beside
 * the pictures: triggers drop a picture's row when it is deleted or replaced,
 * whichever connection does it. Like the image index's, the table is created
 * where missing and leaves the file's `user_version` alone, so a build that
 * knows nothing of it still opens the store.
 *
 * Every picture belongs to a family: the pictures that are the same as the
 * family's first one. A newcomer is compared with that one alone, so a series
 * of shots, each much like the one before, never grows into one family.
 */

import {
  FINGERPRINT_VERSION,
  hashDistance,
  packHash,
  readPicture,
  samePicture,
  unpackHash,
  type PictureDetail,
  type PictureHash,
} from "./fingerprint.js";
import type Database from "better-sqlite3";
import type { PicturePixelReader } from "@omnesis/attachments";

type Db = Database.Database;

/**
 * The most places one picture is linked across. One kept in more is a logo or
 * a signature, and says nothing about where a photo went.
 */
export const MAX_LINKED_COPIES = 12;
const LINK_BATCH = 100;

/**
 * How far a picture's links have got. Between the last two a document may have
 * them already, so whoever removes links looks at both.
 */
const TO_WORK_OUT = 0;
const BEING_WRITTEN = 1;
const WRITTEN = 2;

export function ensureSamePictureSchema(db: Db): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS picture_fingerprints (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      document_id TEXT NOT NULL UNIQUE,
      etag TEXT NOT NULL,
      version INTEGER NOT NULL,
      hash BLOB,
      shape REAL,
      family INTEGER,
      linked INTEGER NOT NULL DEFAULT ${TO_WORK_OUT}
    );
    CREATE INDEX IF NOT EXISTS picture_fingerprints_family
      ON picture_fingerprints (family, id) WHERE family IS NOT NULL;
    CREATE INDEX IF NOT EXISTS picture_fingerprints_linked
      ON picture_fingerprints (linked, document_id);
    CREATE INDEX IF NOT EXISTS picture_fingerprints_content ON picture_fingerprints (etag);
    CREATE TRIGGER IF NOT EXISTS picture_fingerprints_preview_deleted
      AFTER DELETE ON document_previews BEGIN
        DELETE FROM picture_fingerprints WHERE document_id = old.document_id;
      END;
    CREATE TRIGGER IF NOT EXISTS picture_fingerprints_preview_replaced
      AFTER UPDATE OF etag ON document_previews WHEN old.etag IS NOT new.etag BEGIN
        DELETE FROM picture_fingerprints WHERE document_id = old.document_id;
      END;
  `);
}

/** Whether documents may have links to others that keep the same picture. */
export function mayHaveSamePictureLinks(db: Db): boolean {
  return (
    db.prepare("SELECT 1 FROM picture_fingerprints WHERE linked > ? LIMIT 1").get(TO_WORK_OUT) !==
    undefined
  );
}

/** The links a document should have: to each of the others that keep its picture. */
export interface SamePictureLinks {
  documentId: string;
  others: string[];
}

/** A picture whose links have been worked out. */
export interface ComparedPicture {
  documentId: string;
  etag: string;
}

export class SamePictureIndex {
  /** The first picture of each family, by family. */
  private heads: Map<number, PictureHash> | null = null;
  private versionsChecked = false;

  /** `reader` is null where pictures cannot be decoded; nothing is compared then. */
  constructor(
    private readonly db: Db,
    private readonly loadReader: () => Promise<PicturePixelReader | null>,
  ) {}

  /** Pictures whose links have not been worked out, newest first, or null when none can be. */
  async pending(limit: number): Promise<string[] | null> {
    if (!(await this.loadReader())) return null;
    this.forgetOtherVersions();
    const waiting = this.db
      .prepare<[number, number], { document_id: string }>(
        "SELECT document_id FROM picture_fingerprints WHERE linked < ? LIMIT ?",
      )
      .all(WRITTEN, limit);
    if (waiting.length > 0) return waiting.map((row) => row.document_id);
    // Finding that nothing is missing would otherwise read every picture's row.
    if (this.count("picture_fingerprints") >= this.count("document_previews")) return [];
    return this.db
      .prepare<[number], { document_id: string }>(
        `SELECT p.document_id FROM document_previews p INDEXED BY document_previews_newest
          WHERE NOT EXISTS (SELECT 1 FROM picture_fingerprints f
                             WHERE f.document_id = p.document_id)
          ORDER BY p.captured_at DESC LIMIT ?`,
      )
      .all(limit)
      .map((row) => row.document_id);
  }

  /**
   * Find the family of each document's picture, and say which links follow.
   * Those not in `pictures` are previews of something else, such as a page.
   */
  async compare(
    documentIds: readonly string[],
    pictures: readonly string[],
  ): Promise<{ compared: ComparedPicture[]; links: SamePictureLinks[] }> {
    const isPicture = new Set(pictures);
    const compared: ComparedPicture[] = [];
    const links = new Map<string, string[]>();
    for (const documentId of documentIds) {
      const etag = this.db
        .prepare<[string], { etag: string }>(
          "SELECT etag FROM document_previews WHERE document_id = ?",
        )
        .get(documentId)?.etag;
      if (etag === undefined) continue;
      const family = isPicture.has(documentId)
        ? await this.place(documentId, etag)
        : this.keep(documentId, etag, null, null);
      compared.push({ documentId, etag });
      links.set(documentId, []);
      if (family === null) continue;
      const members = this.members(family);
      const others = members.filter((member) => member !== documentId);
      if (members.length <= MAX_LINKED_COPIES) links.set(documentId, others);
      // Kept in one place too many: what was linked before is a logo as well.
      else if (members.length === MAX_LINKED_COPIES + 1) {
        for (const member of others) links.set(member, []);
      }
    }
    return {
      compared,
      links: [...links].map(([documentId, others]) => ({ documentId, others })),
    };
  }

  /** The links of these pictures have been written. */
  settle(compared: readonly ComparedPicture[]): void {
    const settle = this.db.prepare(
      "UPDATE picture_fingerprints SET linked = ? WHERE document_id = ? AND etag = ?",
    );
    this.db.transaction(() => {
      for (const { documentId, etag } of compared) settle.run(WRITTEN, documentId, etag);
    })();
  }

  /** One batch of documents that may have links, after `after`; empty once there are none. */
  linkedDocuments(after: string): string[] {
    return this.db
      .prepare<[string, number, number], { document_id: string }>(
        `SELECT document_id FROM picture_fingerprints
          WHERE document_id > ? AND linked > ? AND family IS NOT NULL
          ORDER BY document_id LIMIT ?`,
      )
      .all(after, TO_WORK_OUT, LINK_BATCH)
      .map((row) => row.document_id);
  }

  /** No document has links any more; every picture's are worked out again when next asked. */
  unsettle(): void {
    this.db
      .prepare("UPDATE picture_fingerprints SET linked = ? WHERE linked > ?")
      .run(TO_WORK_OUT, TO_WORK_OUT);
  }

  /** How many pictures were compared, and how many of them another place keeps too. */
  counts(): { pictures: number; copies: number } {
    return this.db
      .prepare<[], { pictures: number; copies: number }>(
        `SELECT COALESCE(SUM(n), 0) AS pictures, COALESCE(SUM(CASE WHEN n > 1 THEN n END), 0) AS copies
           FROM (SELECT COUNT(*) AS n FROM picture_fingerprints
                  WHERE family IS NOT NULL GROUP BY family)`,
      )
      .get()!;
  }

  private forgetOtherVersions(): void {
    if (this.versionsChecked) return;
    this.db.prepare("DELETE FROM picture_fingerprints WHERE version <> ?").run(FINGERPRINT_VERSION);
    this.versionsChecked = true;
  }

  private count(table: "picture_fingerprints" | "document_previews"): number {
    return this.db.prepare<[], { n: number }>(`SELECT COUNT(*) AS n FROM ${table}`).get()!.n;
  }

  private members(family: number): string[] {
    return this.db
      .prepare<[number, number], { document_id: string }>(
        "SELECT document_id FROM picture_fingerprints WHERE family = ? ORDER BY id LIMIT ?",
      )
      .all(family, MAX_LINKED_COPIES + 2)
      .map((row) => row.document_id);
  }

  /** The family of a picture, joining one or starting its own; null when it cannot be recognised. */
  private async place(documentId: string, etag: string): Promise<number | null> {
    const twin = this.db
      .prepare<[string], { hash: Buffer; shape: number; family: number }>(
        `SELECT hash, shape, family FROM picture_fingerprints
          WHERE etag = ? AND hash IS NOT NULL LIMIT 1`,
      )
      .get(etag);
    if (twin) {
      const known = { words: unpackHash(twin.hash), shape: twin.shape };
      return this.keep(documentId, etag, known, twin.family);
    }
    const picture = await this.detail(documentId, etag);
    if (!picture) return this.keep(documentId, etag, null, null);
    const candidates: Array<{ family: number; distance: number }> = [];
    for (const [family, head] of this.familyHeads()) {
      const distance = hashDistance(picture, head);
      if (distance !== null) candidates.push({ family, distance });
    }
    candidates.sort((a, b) => a.distance - b.distance);
    for (const { family } of candidates) {
      const head = await this.headDetail(family);
      if (head && samePicture(picture, head)) return this.keep(documentId, etag, picture, family);
    }
    return this.keep(documentId, etag, picture, null);
  }

  /** Record a picture; one with a hash and no family starts its own. */
  private keep(
    documentId: string,
    etag: string,
    hash: PictureHash | null,
    family: number | null,
  ): number | null {
    return this.db.transaction(() => {
      this.db
        .prepare(
          `INSERT INTO picture_fingerprints (document_id, etag, version, hash, shape, family, linked)
           SELECT document_id, etag, ?, ?, ?, ?, ? FROM document_previews
            WHERE document_id = ? AND etag = ?
           ON CONFLICT(document_id) DO UPDATE SET
             etag = excluded.etag, version = excluded.version, hash = excluded.hash,
             shape = excluded.shape, family = excluded.family, linked = excluded.linked`,
        )
        .run(
          FINGERPRINT_VERSION,
          hash ? packHash(hash.words) : null,
          hash?.shape ?? null,
          family,
          BEING_WRITTEN,
          documentId,
          etag,
        );
      if (!hash || family !== null) return family;
      const own = this.db
        .prepare<[string], { id: number }>(
          "SELECT id FROM picture_fingerprints WHERE document_id = ?",
        )
        .get(documentId)?.id;
      if (own === undefined) return null;
      this.db.prepare("UPDATE picture_fingerprints SET family = id WHERE id = ?").run(own);
      this.familyHeads().set(own, { words: hash.words, shape: hash.shape });
      return own;
    })();
  }

  /** A family's first picture, moving on to the next where that one has gone. */
  private async headDetail(family: number): Promise<PictureDetail | null> {
    const heads = this.familyHeads();
    const first = this.db
      .prepare<[number], { document_id: string; etag: string; hash: Buffer; shape: number }>(
        `SELECT document_id, etag, hash, shape FROM picture_fingerprints
          WHERE family = ? ORDER BY id LIMIT 1`,
      )
      .get(family);
    if (!first) {
      heads.delete(family);
      return null;
    }
    heads.set(family, {
      words: unpackHash(first.hash),
      shape: first.shape,
    });
    return this.detail(first.document_id, first.etag);
  }

  private async detail(documentId: string, etag: string): Promise<PictureDetail | null> {
    const kept = this.db
      .prepare<[string, string], { image: Buffer }>(
        "SELECT image FROM document_previews WHERE document_id = ? AND etag = ?",
      )
      .get(documentId, etag);
    const read = await this.loadReader();
    const pixels = kept && read ? await read(kept.image) : null;
    return pixels ? readPicture(pixels) : null;
  }

  private familyHeads(): Map<number, PictureHash> {
    if (this.heads) return this.heads;
    this.heads = new Map();
    for (const row of this.db
      .prepare<[], { family: number; hash: Buffer; shape: number }>(
        `SELECT family, hash, shape FROM picture_fingerprints
          WHERE family IS NOT NULL AND hash IS NOT NULL ORDER BY family, id`,
      )
      .iterate()) {
      if (this.heads.has(row.family)) continue;
      this.heads.set(row.family, {
        words: unpackHash(row.hash),
        shape: row.shape,
      });
    }
    return this.heads;
  }
}
