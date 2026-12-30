// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Which kept pictures have been described and which are waiting, in the
 * preview store's file.
 *
 * It sits beside the pictures because it changes with them: triggers add a row
 * for a new picture, start a replaced one over and drop a deleted one's,
 * whichever connection does it. The descriptions themselves are kept with the
 * documents and outlive the pictures; see `data/document-captions.ts`.
 *
 * Like the image index's, the tables are created where missing and leave the
 * file's `user_version` alone.
 */

import type Database from "better-sqlite3";

type Db = Database.Database;

/**
 * - `unsorted`: not known yet whether its document is a picture
 * - `other`: a picture of something else, such as a page of a document
 * - `withheld`: a picture of a source whose pictures the owner keeps from the model
 * - `waiting`: a picture with no description
 * - `again`: described before, and the owner asked for another
 * - `described`, `nothing` (the model had nothing to say), `failed`: done
 */
export type CaptionStateName =
  "unsorted" | "other" | "withheld" | "waiting" | "again" | "described" | "nothing" | "failed";

export interface PictureToDescribe {
  documentId: string;
  sourceId: string;
  etag: string;
  /** Asked for again although it had been done. */
  again: boolean;
  /** Calls made for it that did not end in an answer. */
  attempts: number;
}

export interface CaptionCounts {
  /** Kept pictures whose document is a picture. */
  images: number;
  described: number;
  nothing: number;
  failed: number;
  /** Pictures to describe, those asked for again included. */
  waiting: number;
  /** Pictures asked for again. A description one already has serves until the next is written. */
  again: number;
}

/** When the role was assigned, for an owner who wants only newer pictures described. */
const ASSIGNED_SINCE = "captions_assigned_since";
/** When every picture was last asked for again. */
const AGAIN_SINCE = "captions_again_since";
/** Set while pictures done before then are still being marked. */
const AGAIN_MARKING = "captions_again_marking";
/** The value of {@link AGAIN_MARKING} while only the failed ones are marked. */
const FAILED_ONLY = "failed";
/** Whether readers were given the descriptions when the index was last told to read them all. */
const INDEXED_AS_SHOWN = "captions_indexed_as_shown";
/** The model the last request to describe every picture again was made to. */
const AGAIN_BY = "captions_again_by";
/** The model last seen to read pictures, and when. */
const SEES = "captions_model_sees";

/** Calls that ended without an answer before a picture is left alone. */
export const MAX_ATTEMPTS = 3;

const NOW = "strftime('%Y-%m-%dT%H:%M:%fZ', 'now')";

/**
 * The triggers delete and insert, never `INSERT OR REPLACE`: the statement that
 * fires a trigger imposes its own way of handling a conflict on it.
 */
export function ensureCaptionStateSchema(db: Db): void {
  const existed = db
    .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'image_descriptions'")
    .get();
  db.transaction(() => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS image_descriptions (
        document_id TEXT PRIMARY KEY,
        state TEXT NOT NULL,
        captured_at TEXT NOT NULL,
        arrived_at TEXT NOT NULL,
        attempts INTEGER NOT NULL DEFAULT 0,
        marked_at TEXT NOT NULL DEFAULT ''
      );
      CREATE INDEX IF NOT EXISTS image_descriptions_queue
        ON image_descriptions (state, attempts, captured_at DESC);
      CREATE INDEX IF NOT EXISTS image_descriptions_arrival
        ON image_descriptions (state, arrived_at, attempts, captured_at DESC, document_id);
      CREATE TRIGGER IF NOT EXISTS image_descriptions_preview_added
        AFTER INSERT ON document_previews BEGIN
          DELETE FROM image_descriptions WHERE document_id = new.document_id;
          INSERT INTO image_descriptions (document_id, state, captured_at, arrived_at)
          VALUES (new.document_id, 'unsorted', new.captured_at, ${NOW});
        END;
      CREATE TRIGGER IF NOT EXISTS image_descriptions_preview_replaced
        AFTER UPDATE OF etag ON document_previews WHEN old.etag IS NOT new.etag BEGIN
          DELETE FROM image_descriptions WHERE document_id = new.document_id;
          INSERT INTO image_descriptions (document_id, state, captured_at, arrived_at)
          VALUES (new.document_id, 'unsorted', new.captured_at, ${NOW});
        END;
      CREATE TRIGGER IF NOT EXISTS image_descriptions_preview_deleted
        AFTER DELETE ON document_previews BEGIN
          DELETE FROM image_descriptions WHERE document_id = old.document_id;
        END;
    `);
    // Pictures kept before the table was there arrived before any assignment.
    if (!existed) {
      db.exec(`
        INSERT OR IGNORE INTO image_descriptions (document_id, state, captured_at, arrived_at)
        SELECT document_id, 'unsorted', captured_at, '' FROM document_previews
      `);
    }
  })();
}

export class CaptionState {
  constructor(private readonly db: Db) {}

  /** Pictures not sorted yet, newest first, with the exact picture each has now. */
  unsorted(limit: number): Array<{ documentId: string; sourceId: string; etag: string }> {
    return this.db
      .prepare<[number], { documentId: string; sourceId: string; etag: string }>(
        `SELECT d.document_id AS documentId, p.source_id AS sourceId, p.etag
           FROM image_descriptions d JOIN document_previews p USING (document_id)
          WHERE d.state = 'unsorted' ORDER BY d.attempts, d.captured_at DESC LIMIT ?`,
      )
      .all(limit);
  }

  /**
   * Sort a source's pictures again after the owner allowed or stopped its
   * pictures being described, leaving those that are done as they are.
   */
  sortAgain(sourceId: string, describes: boolean): void {
    const states = describes ? "'withheld'" : "'waiting', 'again', 'failed'";
    this.db
      .prepare(
        `UPDATE image_descriptions SET state = 'unsorted'
          WHERE state IN (${states})
            AND document_id IN (SELECT document_id FROM document_previews WHERE source_id = ?)`,
      )
      .run(sourceId);
  }

  /** Put pictures in the state they were found to be in; one replaced meanwhile is left alone. */
  sort(
    pictures: ReadonlyArray<{ documentId: string; etag: string; state: CaptionStateName }>,
  ): void {
    this.db.transaction(() => {
      for (const { documentId, etag, state } of pictures) this.mark(documentId, etag, state);
    })();
  }

  /**
   * The next pictures to describe, newest first: those without a description,
   * then those asked for again. With `arrivedSince`, only pictures that arrived
   * from then on; asking again is a request of its own and is not limited by it.
   */
  next(limit: number, arrivedSince: string | null): PictureToDescribe[] {
    const waiting =
      arrivedSince === null ? this.queued("waiting", limit) : this.arrived(limit, arrivedSince);
    const rest = limit - waiting.length;
    return rest > 0 ? [...waiting, ...this.queued("again", rest)] : waiting;
  }

  private queued(state: "waiting" | "again", limit: number): PictureToDescribe[] {
    return this.db
      .prepare<[string, number], Omit<PictureToDescribe, "again">>(
        `SELECT d.document_id AS documentId, p.source_id AS sourceId, p.etag, d.attempts
           FROM image_descriptions d JOIN document_previews p USING (document_id)
          WHERE d.state = ? ORDER BY d.attempts, d.captured_at DESC LIMIT ?`,
      )
      .all(state, limit)
      .map((row) => ({ ...row, again: state === "again" }));
  }

  private arrived(limit: number, since: string): PictureToDescribe[] {
    return this.db
      .prepare<[string, number], Omit<PictureToDescribe, "again">>(
        `SELECT d.document_id AS documentId, p.source_id AS sourceId, p.etag, d.attempts
           FROM (SELECT document_id, attempts, captured_at
                   FROM image_descriptions INDEXED BY image_descriptions_arrival
                  WHERE state = 'waiting' AND arrived_at >= ?
                  ORDER BY attempts, captured_at DESC LIMIT ?) d
           JOIN document_previews p USING (document_id)
          ORDER BY d.attempts, d.captured_at DESC`,
      )
      .all(since, limit)
      .map((row) => ({ ...row, again: false }));
  }

  /** Record how describing `etag` ended; nothing happens when the picture was replaced meanwhile. */
  mark(documentId: string, etag: string, state: CaptionStateName): void {
    this.db
      .prepare(
        `UPDATE image_descriptions SET state = ?, marked_at = ?, attempts = 0
          WHERE document_id = ?
            AND ? = (SELECT etag FROM document_previews WHERE document_id = ?)`,
      )
      .run(state, new Date().toISOString(), documentId, etag, documentId);
  }

  /**
   * Count a call for this picture before it is made. A gateway that goes down
   * during it finds the call counted, so one that keeps going down does not
   * pay for the same picture without end; the picture waits behind the others.
   */
  beginAttempt(documentId: string): void {
    this.db
      .prepare("UPDATE image_descriptions SET attempts = attempts + 1 WHERE document_id = ?")
      .run(documentId);
  }

  /** Take back a counted call whose failure says nothing about the picture. */
  withdrawAttempt(documentId: string): void {
    this.db
      .prepare(
        "UPDATE image_descriptions SET attempts = attempts - 1 WHERE document_id = ? AND attempts > 0",
      )
      .run(documentId);
  }

  /**
   * After the last attempt the picture is left alone: `described` when it
   * still has an earlier description, otherwise `failed`. Before that it stays
   * where it is.
   */
  settleFailure(documentId: string, etag: string, hasDescription: boolean): void {
    this.db
      .prepare(
        `UPDATE image_descriptions SET state = ?, marked_at = ?
          WHERE document_id = ? AND attempts >= ${MAX_ATTEMPTS}
            AND ? = (SELECT etag FROM document_previews WHERE document_id = ?)`,
      )
      .run(
        hasDescription ? "described" : "failed",
        new Date().toISOString(),
        documentId,
        etag,
        documentId,
      );
  }

  /**
   * Pictures in id order after `afterId`, whatever their state: asking only
   * for the described ones would read the whole table when there are few.
   */
  pictures(
    afterId: string,
    limit: number,
  ): Array<{ documentId: string; etag: string; state: CaptionStateName }> {
    return this.db
      .prepare<[string, number], { documentId: string; etag: string; state: CaptionStateName }>(
        `SELECT d.document_id AS documentId, p.etag, d.state
           FROM image_descriptions d JOIN document_previews p USING (document_id)
          WHERE d.document_id > ? ORDER BY d.document_id LIMIT ?`,
      )
      .all(afterId, limit);
  }

  /** A picture asked for again counts as such at once, before {@link markAgain} has reached it. */
  counts(arrivedSince: string | null): CaptionCounts {
    const asked = this.askedAgain();
    const state = asked ? `CASE WHEN ${asked.which} THEN 'again' ELSE state END` : "state";
    const byState = new Map(
      this.db
        .prepare<string[], { state: CaptionStateName; n: number }>(
          `SELECT ${state} AS state, COUNT(*) AS n FROM image_descriptions GROUP BY 1`,
        )
        .all(...(asked?.values ?? []))
        .map(({ state, n }) => [state, n]),
    );
    const of = (state: CaptionStateName) => byState.get(state) ?? 0;
    const waiting =
      arrivedSince === null
        ? of("waiting")
        : this.db
            .prepare<[string], { n: number }>(
              `SELECT COUNT(*) AS n FROM image_descriptions INDEXED BY image_descriptions_arrival
                WHERE state = 'waiting' AND arrived_at >= ?`,
            )
            .get(arrivedSince)!.n;
    return {
      images: of("waiting") + of("again") + of("described") + of("nothing") + of("failed"),
      described: of("described"),
      nothing: of("nothing"),
      failed: of("failed"),
      waiting: waiting + of("again"),
      again: of("again"),
    };
  }

  /** Whether a source has a kept picture that can be described. */
  hasPicturesOf(sourceId: string): boolean {
    return (
      this.db
        .prepare(
          `SELECT 1 FROM document_previews p JOIN image_descriptions d USING (document_id)
            WHERE p.source_id = ? AND d.state NOT IN ('unsorted', 'other', 'withheld') LIMIT 1`,
        )
        .get(sourceId) !== undefined
    );
  }

  /** When the role was assigned, noting now if it had not been. */
  assignedSince(): string {
    const known = this.read(ASSIGNED_SINCE);
    if (known !== null) return known;
    const now = new Date().toISOString();
    this.write(ASSIGNED_SINCE, now);
    return now;
  }

  unassigned(): void {
    this.write(ASSIGNED_SINCE, null);
  }

  /**
   * Ask `model` for every picture done so far again. {@link markAgain} then
   * marks them. While the same model still has some of them to do from an
   * earlier request, that request goes on and nothing it did is done twice.
   */
  askAgain(model: string): void {
    const request = this.db.transaction(() => {
      const underWay =
        this.read(AGAIN_MARKING) === "1" ||
        this.db.prepare("SELECT 1 FROM image_descriptions WHERE state = 'again' LIMIT 1").get() !==
          undefined;
      if (underWay && this.read(AGAIN_BY) === model) return;
      this.write(AGAIN_BY, model);
      this.write(AGAIN_SINCE, new Date().toISOString());
      this.write(AGAIN_MARKING, "1");
    });
    // See #2527 — take the write lock before a picture comparison can invalidate the queue read.
    request.immediate();
  }

  /** Ask again only for the pictures the model could not describe. */
  askFailedAgain(): void {
    // Every picture is being asked for already, those among them.
    if (this.read(AGAIN_MARKING) === null) this.write(AGAIN_MARKING, FAILED_ONLY);
  }

  /** Note that `model` was seen to read pictures now, or with null that it was not. */
  noteModelSees(model: string | null): void {
    this.write(SEES, model === null ? null : JSON.stringify([model, Date.now()]));
  }

  /** When `model` was last seen to read pictures, as epoch milliseconds, if it was the last one checked. */
  modelSeenAt(model: string): number | null {
    const [known, at] = JSON.parse(this.read(SEES) ?? "[]") as [string?, number?];
    return known === model && at !== undefined ? at : null;
  }

  /** From when on a description answers the last request to describe them again; '' when there was none. */
  againSince(): string {
    return this.read(AGAIN_SINCE) ?? "";
  }

  /** Mark up to `limit` pictures the owner asked for again; false once all are. */
  markAgain(limit: number): boolean {
    const asked = this.askedAgain();
    if (!asked) return false;
    const { changes } = this.db
      .prepare(
        `UPDATE image_descriptions SET state = 'again', attempts = 0
          WHERE document_id IN (
            SELECT document_id FROM image_descriptions WHERE ${asked.which} LIMIT ?)`,
      )
      .run(...asked.values, limit);
    if (changes > 0) return true;
    this.write(AGAIN_MARKING, null);
    return false;
  }

  /** The pictures the owner asked for again that are not marked yet; null once all are. */
  private askedAgain(): { which: string; values: string[] } | null {
    const marking = this.read(AGAIN_MARKING);
    if (marking === null) return null;
    if (marking === FAILED_ONLY) return { which: "state = 'failed'", values: [] };
    return {
      which: "state IN ('described', 'nothing', 'failed') AND marked_at <= ?",
      values: [this.againSince()],
    };
  }

  /** Whether the index last read the descriptions as shown to readers; not known before the first time. */
  indexedAsShown(): boolean | null {
    const value = this.read(INDEXED_AS_SHOWN);
    return value === null ? null : value === "1";
  }

  noteIndexedAsShown(shown: boolean): void {
    this.write(INDEXED_AS_SHOWN, shown ? "1" : "0");
  }

  private read(key: string): string | null {
    return (
      this.db
        .prepare<[string], { value: string }>("SELECT value FROM image_index_state WHERE key = ?")
        .get(key)?.value ?? null
    );
  }

  private write(key: string, value: string | null): void {
    if (value === null) {
      this.db.prepare("DELETE FROM image_index_state WHERE key = ?").run(key);
      return;
    }
    this.db
      .prepare(
        `INSERT INTO image_index_state (key, value) VALUES (?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      )
      .run(key, value);
  }
}
