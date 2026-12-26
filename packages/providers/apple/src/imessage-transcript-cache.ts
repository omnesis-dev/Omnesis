// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Durable transcript sidecar for iMessage voice clips.
 *
 * iMessage's `chat.db` is Apple's database — Omnesis reads it strictly
 * read-only, so a transcript can't be written back into it. Whisper
 * transcription is slow (seconds per clip), and the iMessage source re-reads a
 * whole day's messages on every affected sync, so without a cache a busy day
 * would re-transcribe its voice clips on every cycle. This better-sqlite3 store,
 * rooted under the collector's `configDir`, persists each clip's transcript so a
 * second sync reuses it instead of re-calling the transcriber.
 *
 * Keyed by Apple attachment GUID when present, with a file-path fallback for
 * older rows. Stored size and mtime guard against local file replacements:
 * a mismatch is treated as a cache miss. `""` is a valid cached transcript
 * (no speech detected) and is honored, not retried.
 *
 * The same store keeps the clips whose transcription has not succeeded yet:
 * one row per clip with its attempt count, the time of its next attempt and
 * what the last attempt reported, keyed to the day-chat it belongs to. The
 * source re-renders a day once a clip in it is due again, so a clip that
 * found no transcriber or a backend that was down is retried on a schedule
 * instead of whenever its day happens to change.
 *
 * A clip whose file is empty — its bytes have not arrived on this Mac — is
 * kept pending under {@link AUDIO_NOT_DOWNLOADED}, so its day is looked at
 * again on the same schedule, but it is not counted as awaiting a transcript.
 *
 * A clip the gateway will not take is kept apart, with the size and mtime it
 * had and why: bytes that decode to no audio, or a file larger than the
 * gateway transcribes. It is not sent again while the file is unchanged, since
 * the same bytes get the same answer. A resync forgets these, so a decoder
 * that has since improved is given another try.
 *
 * The same store also keeps what reading a photo, PDF or other file found:
 * its extracted text, or that a read ran and found none. A day is rendered
 * again whenever anything in it changes, and OCR takes most of a second per
 * image, so an unchanged file is read once. The entry holds the file's size
 * and mtime and the text limit it was read with; a file that changed, or a
 * different limit, is read again. A read that failed is never kept, so it is
 * tried again on the next render. A resync keeps these: they describe the
 * file's bytes, which a resync does not change. Each entry names the day-chat
 * whose message carried the file, so a day rendered again drops the entries
 * of files it no longer holds, and a day that no longer exists drops them all:
 * the text of a file deleted from Messages does not outlive it here.
 *
 * Last, it keeps how many documents a file's text took when a resync limited
 * to PDFs wrote it: the source's snapshot must name each of them, and that
 * resync cannot write the cursor the snapshot otherwise reads this from. The
 * day's next render does, and drops the entry.
 */

import { chmodSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import Database from "better-sqlite3";
import {
  AUDIO_TOO_LARGE,
  AUDIO_UNREADABLE,
  readStorageKeySync,
  storageEncryptionRequired,
  TRANSCRIBER_UNAVAILABLE,
  type ExtractionResult,
} from "@omnesis/core";
import { openTranscriptDatabase } from "./imessage-transcript-storage.js";

/** A cached transcript row. */
export interface CachedTranscript {
  transcript: string;
  durationSec?: number;
}

/**
 * The `lastError` of a pending clip whose file is empty: its bytes have not
 * been downloaded to this Mac (offloaded to iCloud, or a download that
 * stopped). Nothing was sent; the clip is tried again once the bytes arrive.
 */
export const AUDIO_NOT_DOWNLOADED = "audio-missing";

/** Why the gateway will not take a clip whose bytes are unchanged. */
export type RejectedClipReason = typeof AUDIO_UNREADABLE | typeof AUDIO_TOO_LARGE;

/** A clip still to transcribe: how often it was tried, when it is due, and why it failed. */
export interface PendingTranscription {
  attempts: number;
  nextAttemptMs: number;
  lastError: string;
}

/**
 * The clips with no transcript yet, how many of them found no transcriber, the
 * clips whose audio could not be decoded, and those too large to transcribe.
 * A clip whose bytes have not been downloaded awaits nothing, so it is not
 * counted.
 */
export interface TranscriptionBacklogCounts {
  awaiting: number;
  transcriberUnavailable: number;
  unreadable: number;
  tooLarge: number;
}

/**
 * Seconds between attempts, by attempt number; the last step repeats. Short
 * enough that a model assigned a minute later is used within the hour, long
 * enough that a clip nothing can transcribe costs a handful of calls a day.
 */
const RETRY_BACKOFF_SEC = [20, 60, 300, 1800, 7200, 21_600, 43_200];

/**
 * SQLite-backed transcript cache. Opens (and creates) a `transcripts.db` under
 * `<configDir>/apple-imessage/`. A `:memory:` database is used when `configDir`
 * is undefined (tests / no durable home) — the cache then lives only for the
 * process, which still de-dupes within a single sync run.
 */
export class IMessageTranscriptCache {
  private db: Database.Database;
  private closeDb?: () => void;
  private getStmt: Database.Statement;
  private setStmt: Database.Statement;
  private pendingStmt: Database.Statement;
  private recordFailureStmt: Database.Statement;
  private settleStmt: Database.Statement;
  private dueDaysStmt: Database.Statement;
  private retainDayStmt: Database.Statement;
  private forgetDayStmt: Database.Statement;
  private backlogStmt: Database.Statement;
  private unreadableStmt: Database.Statement;
  private recordUnreadableStmt: Database.Statement;
  private clearUnreadableStmt: Database.Statement;
  private retainUnreadableDayStmt: Database.Statement;
  private forgetUnreadableDayStmt: Database.Statement;
  private forgetAllUnreadableStmt: Database.Statement;
  private getExtractionStmt: Database.Statement;
  private setExtractionStmt: Database.Statement;
  private retainExtractionDayStmt: Database.Statement;
  private forgetExtractionDayStmt: Database.Statement;

  constructor(configDir?: string) {
    this.db = this.openDb(configDir);
    try {
      this.db.pragma("journal_mode = WAL");
      this.db.pragma("synchronous = NORMAL");
      this.db.exec(`
      CREATE TABLE IF NOT EXISTS transcripts (
        attachment_guid TEXT PRIMARY KEY,
        size INTEGER NOT NULL,
        mtime_ms REAL,
        transcript TEXT NOT NULL,
        duration_sec REAL
      )
    `);
      const columns = this.db.prepare("PRAGMA table_info(transcripts)").all() as { name: string }[];
      if (!columns.some((c) => c.name === "mtime_ms")) {
        this.db.exec("ALTER TABLE transcripts ADD COLUMN mtime_ms REAL");
      }
      this.db.exec(`
      CREATE TABLE IF NOT EXISTS pending_transcriptions (
        attachment_guid TEXT PRIMARY KEY,
        day_key TEXT NOT NULL,
        attempts INTEGER NOT NULL,
        next_attempt_ms REAL NOT NULL,
        last_error TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS pending_transcriptions_due
        ON pending_transcriptions(next_attempt_ms);
      CREATE TABLE IF NOT EXISTS unreadable_clips (
        attachment_guid TEXT PRIMARY KEY,
        day_key TEXT NOT NULL,
        size INTEGER NOT NULL,
        mtime_ms REAL
      );
      CREATE INDEX IF NOT EXISTS unreadable_clips_day ON unreadable_clips(day_key);
      CREATE TABLE IF NOT EXISTS document_parts (
        external_id TEXT PRIMARY KEY,
        parts INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS extracted_texts (
        attachment_guid TEXT PRIMARY KEY,
        day_key TEXT NOT NULL,
        size INTEGER NOT NULL,
        mtime_ms REAL NOT NULL,
        max_text_length INTEGER NOT NULL,
        result TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS extracted_texts_day ON extracted_texts(day_key);
    `);
      // `unreadable_clips` holds every clip the gateway will not take; a
      // sidecar from before it held more than undecodable ones gains the reason.
      const rejectedColumns = this.db.prepare("PRAGMA table_info(unreadable_clips)").all() as {
        name: string;
      }[];
      if (!rejectedColumns.some((c) => c.name === "reason")) {
        this.db.exec(
          `ALTER TABLE unreadable_clips ADD COLUMN reason TEXT NOT NULL DEFAULT '${AUDIO_UNREADABLE}'`,
        );
      }
      this.getStmt = this.db.prepare(
        "SELECT transcript, duration_sec as durationSec, size, mtime_ms as mtimeMs FROM transcripts WHERE attachment_guid = ?",
      );
      this.setStmt = this.db.prepare(
        `INSERT INTO transcripts (attachment_guid, size, mtime_ms, transcript, duration_sec)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(attachment_guid) DO UPDATE SET
         size = excluded.size,
         mtime_ms = excluded.mtime_ms,
         transcript = excluded.transcript,
         duration_sec = excluded.duration_sec`,
      );
      this.pendingStmt = this.db.prepare(
        `SELECT attempts, next_attempt_ms AS nextAttemptMs, last_error AS lastError
         FROM pending_transcriptions WHERE attachment_guid = ?`,
      );
      this.recordFailureStmt = this.db.prepare(
        `INSERT INTO pending_transcriptions (attachment_guid, day_key, attempts, next_attempt_ms, last_error)
         VALUES (?, ?, 1, ?, ?)
         ON CONFLICT(attachment_guid) DO UPDATE SET
           day_key = excluded.day_key,
           attempts = attempts + 1,
           next_attempt_ms = ?,
           last_error = excluded.last_error`,
      );
      this.settleStmt = this.db.prepare(
        "DELETE FROM pending_transcriptions WHERE attachment_guid = ?",
      );
      this.dueDaysStmt = this.db.prepare(
        "SELECT DISTINCT day_key AS dayKey FROM pending_transcriptions WHERE next_attempt_ms <= ? ORDER BY day_key LIMIT ?",
      );
      this.retainDayStmt = this.db.prepare(
        `DELETE FROM pending_transcriptions
         WHERE day_key = ? AND attachment_guid NOT IN (SELECT value FROM json_each(?))`,
      );
      this.forgetDayStmt = this.db.prepare("DELETE FROM pending_transcriptions WHERE day_key = ?");
      this.backlogStmt = this.db.prepare(
        `SELECT COALESCE(SUM(last_error <> @notDownloaded), 0) AS awaiting,
                COALESCE(SUM(last_error = @noTranscriber), 0) AS transcriberUnavailable,
                (SELECT COUNT(*) FROM unreadable_clips WHERE reason = @unreadable) AS unreadable,
                (SELECT COUNT(*) FROM unreadable_clips WHERE reason = @tooLarge) AS tooLarge
         FROM pending_transcriptions`,
      );
      this.unreadableStmt = this.db.prepare(
        "SELECT size, mtime_ms AS mtimeMs, reason FROM unreadable_clips WHERE attachment_guid = ?",
      );
      this.recordUnreadableStmt = this.db.prepare(
        `INSERT INTO unreadable_clips (attachment_guid, day_key, size, mtime_ms, reason)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(attachment_guid) DO UPDATE SET
           day_key = excluded.day_key,
           size = excluded.size,
           mtime_ms = excluded.mtime_ms,
           reason = excluded.reason`,
      );
      this.clearUnreadableStmt = this.db.prepare(
        "DELETE FROM unreadable_clips WHERE attachment_guid = ?",
      );
      this.retainUnreadableDayStmt = this.db.prepare(
        `DELETE FROM unreadable_clips
         WHERE day_key = ? AND attachment_guid NOT IN (SELECT value FROM json_each(?))`,
      );
      this.forgetUnreadableDayStmt = this.db.prepare(
        "DELETE FROM unreadable_clips WHERE day_key = ?",
      );
      this.forgetAllUnreadableStmt = this.db.prepare("DELETE FROM unreadable_clips");
      this.getExtractionStmt = this.db.prepare(
        `SELECT size, mtime_ms AS mtimeMs, max_text_length AS maxTextLength, result
         FROM extracted_texts WHERE attachment_guid = ?`,
      );
      this.setExtractionStmt = this.db.prepare(
        `INSERT INTO extracted_texts (attachment_guid, day_key, size, mtime_ms, max_text_length, result)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(attachment_guid) DO UPDATE SET
           day_key = excluded.day_key,
           size = excluded.size,
           mtime_ms = excluded.mtime_ms,
           max_text_length = excluded.max_text_length,
           result = excluded.result`,
      );
      this.retainExtractionDayStmt = this.db.prepare(
        `DELETE FROM extracted_texts
         WHERE day_key = ? AND attachment_guid NOT IN (SELECT value FROM json_each(?))`,
      );
      this.forgetExtractionDayStmt = this.db.prepare(
        "DELETE FROM extracted_texts WHERE day_key = ?",
      );
    } catch (error) {
      this.close();
      throw error;
    }
  }

  private openDb(configDir?: string): Database.Database {
    if (!configDir) return new Database(":memory:");
    const key = readStorageKeySync("imessage-transcripts", { configDir });
    if (!key && storageEncryptionRequired(configDir)) {
      throw new Error(
        "iMessage transcript encryption key is unavailable; restore the local keyring before syncing",
      );
    }
    try {
      const dir = join(configDir, "apple-imessage");
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      chmodSync(dir, 0o700);
      const opened = openTranscriptDatabase(join(dir, "transcripts.db"), key);
      this.closeDb = opened.close;
      return opened.db;
    } finally {
      key?.fill(0);
    }
  }

  /**
   * Look up a cached transcript by attachment guid/path. Returns undefined on
   * a miss or when the stored size/mtime doesn't match the current file.
   */
  get(attachmentGuid: string, size: number, mtimeMs?: number): CachedTranscript | undefined {
    const row = this.getStmt.get(attachmentGuid) as
      | { transcript: string; durationSec: number | null; size: number; mtimeMs: number | null }
      | undefined;
    if (!row) return undefined;
    if (row.size !== size) return undefined;
    if (mtimeMs !== undefined && row.mtimeMs !== mtimeMs) return undefined;
    return {
      transcript: row.transcript,
      durationSec: row.durationSec ?? undefined,
    };
  }

  /**
   * Persist a transcript for an attachment guid. `""` is a valid value. A
   * transcript settles the clip, so any pending attempt or unreadable verdict
   * for it is dropped.
   */
  set(
    attachmentGuid: string,
    size: number,
    mtimeMs: number | undefined,
    value: CachedTranscript,
  ): void {
    this.setStmt.run(
      attachmentGuid,
      size,
      mtimeMs ?? null,
      value.transcript,
      value.durationSec ?? null,
    );
    this.settleStmt.run(attachmentGuid);
    this.clearUnreadableStmt.run(attachmentGuid);
  }

  /** The pending attempt for a clip, if a previous attempt failed. */
  pending(attachmentGuid: string): PendingTranscription | undefined {
    return this.pendingStmt.get(attachmentGuid) as PendingTranscription | undefined;
  }

  /**
   * Record a failed attempt and schedule the next one on the backoff ladder.
   * `dayKey` names the day-chat to re-render when the clip is due.
   */
  recordFailure(attachmentGuid: string, dayKey: string, error: string, nowMs: number): void {
    const prior = this.pending(attachmentGuid);
    const attempts = (prior?.attempts ?? 0) + 1;
    const delaySec = RETRY_BACKOFF_SEC[Math.min(attempts - 1, RETRY_BACKOFF_SEC.length - 1)];
    const next = nowMs + delaySec * 1000;
    this.db.transaction(() => {
      this.recordFailureStmt.run(attachmentGuid, dayKey, next, error, next);
      this.clearUnreadableStmt.run(attachmentGuid);
    })();
  }

  /**
   * Why the gateway would not take the clip while it had this size and mtime,
   * if it would not. A changed file is a different clip, so it is tried again.
   */
  rejectedAs(
    attachmentGuid: string,
    size: number,
    mtimeMs?: number,
  ): RejectedClipReason | undefined {
    const row = this.unreadableStmt.get(attachmentGuid) as
      { size: number; mtimeMs: number | null; reason: RejectedClipReason } | undefined;
    if (!row || row.size !== size) return undefined;
    return mtimeMs === undefined || row.mtimeMs === mtimeMs ? row.reason : undefined;
  }

  /**
   * Record that the gateway will not take the clip at this size and mtime,
   * and why. It leaves the pending clips: nothing is due for it any more.
   */
  recordRejected(
    attachmentGuid: string,
    dayKey: string,
    size: number,
    mtimeMs: number | undefined,
    reason: RejectedClipReason,
  ): void {
    this.db.transaction(() => {
      this.recordUnreadableStmt.run(attachmentGuid, dayKey, size, mtimeMs ?? null, reason);
      this.settleStmt.run(attachmentGuid);
    })();
  }

  /** Forget every rejected clip, so a resync sends those clips again. */
  forgetRejected(): void {
    this.forgetAllUnreadableStmt.run();
  }

  /** The day-chats holding a clip whose next attempt is due, earliest-named first, at most `limit`. */
  dueDayKeys(nowMs: number, limit = Number.MAX_SAFE_INTEGER): string[] {
    return (this.dueDaysStmt.all(nowMs, limit) as { dayKey: string }[]).map((row) => row.dayKey);
  }

  /**
   * Keep only the named clips pending, and the named clips rejected, for a
   * day, so a clip that left the chat, or was transcribed through another
   * key, stops holding the day due and stops being reported.
   */
  retainForDay(
    dayKey: string,
    pendingGuids: readonly string[],
    rejectedGuids: readonly string[],
  ): void {
    this.db.transaction(() => {
      this.retainDayStmt.run(dayKey, JSON.stringify(pendingGuids));
      this.retainUnreadableDayStmt.run(dayKey, JSON.stringify(rejectedGuids));
    })();
  }

  /**
   * Drop every pending attempt, rejected clip and kept file reading of a
   * day-chat that no longer exists.
   */
  forgetDay(dayKey: string): void {
    this.db.transaction(() => {
      this.forgetDayStmt.run(dayKey);
      this.forgetUnreadableDayStmt.run(dayKey);
      this.forgetExtractionDayStmt.run(dayKey);
    })();
  }

  /**
   * How many clips still await a transcript, how many of them found no
   * transcriber, how many could not be decoded, and how many are too large.
   */
  backlog(): TranscriptionBacklogCounts {
    return this.backlogStmt.get({
      notDownloaded: AUDIO_NOT_DOWNLOADED,
      noTranscriber: TRANSCRIBER_UNAVAILABLE,
      unreadable: AUDIO_UNREADABLE,
      tooLarge: AUDIO_TOO_LARGE,
    }) as TranscriptionBacklogCounts;
  }

  /**
   * What an earlier read of the attachment's file found, while the file still
   * has this size and mtime and the read still holds under this text limit:
   * its text, or `noText` when the read found none. `undefined` on a miss.
   *
   * A read made to the same limit holds. So does one made to a lower limit
   * that was not cut by it: it is the file's whole text, which a higher limit
   * would read no differently.
   */
  getExtraction(
    attachmentGuid: string,
    size: number,
    mtimeMs: number,
    maxTextLength: number,
  ): ExtractionResult | undefined {
    const row = this.getExtractionStmt.get(attachmentGuid) as
      { size: number; mtimeMs: number; maxTextLength: number; result: string } | undefined;
    if (!row) return undefined;
    if (row.size !== size || row.mtimeMs !== mtimeMs) return undefined;
    if (row.maxTextLength > maxTextLength) return undefined;
    const result = parseExtraction(row.result);
    if (row.maxTextLength < maxTextLength && result?.truncated !== false) return undefined;
    return result;
  }

  /**
   * Keep what a read of the attachment's file found, under the day-chat whose
   * message carried it. Only a settled answer belongs here — text, or a read
   * that ran and found none — never a failure.
   */
  setExtraction(
    attachmentGuid: string,
    dayKey: string,
    size: number,
    mtimeMs: number,
    maxTextLength: number,
    result: ExtractionResult,
  ): void {
    const stored: ExtractionResult = {
      text: result.text,
      truncated: result.truncated,
      ...(result.pages !== undefined ? { pages: result.pages } : {}),
      ...(result.noText ? { noText: true as const } : {}),
      ...(result.extra !== undefined ? { extra: result.extra } : {}),
    };
    this.setExtractionStmt.run(
      attachmentGuid,
      dayKey,
      size,
      mtimeMs,
      maxTextLength,
      JSON.stringify(stored),
    );
  }

  /**
   * Keep only the named files' readings for a day, so the reading of a file
   * whose message left the chat is dropped when its day is rendered again.
   */
  retainExtractionsForDay(dayKey: string, attachmentGuids: readonly string[]): void {
    this.retainExtractionDayStmt.run(dayKey, JSON.stringify(attachmentGuids));
  }

  /** Remember how many documents an attachment's text took, for the snapshot. */
  noteParts(externalId: string, parts: number): void {
    this.db
      .prepare("INSERT OR REPLACE INTO document_parts (external_id, parts) VALUES (?, ?)")
      .run(externalId, parts);
  }

  /** The document counts noted since the days they belong to last rendered. */
  notedParts(): Map<string, number> {
    const rows = this.db.prepare("SELECT external_id, parts FROM document_parts").all() as {
      external_id: string;
      parts: number;
    }[];
    return new Map(rows.map((row) => [row.external_id, row.parts]));
  }

  /** The source's own record now says how many documents these took. */
  forgetParts(externalIds: readonly string[]): void {
    this.db
      .prepare("DELETE FROM document_parts WHERE external_id IN (SELECT value FROM json_each(?))")
      .run(JSON.stringify(externalIds));
  }

  /** Close the underlying database. */
  close(): void {
    try {
      if (this.closeDb) this.closeDb();
      else this.db.close();
    } catch {
      // Best-effort — a double close or already-closed handle is harmless.
    }
  }
}

/** A kept extraction, or `undefined` for a row that does not read as one. */
function parseExtraction(json: string): ExtractionResult | undefined {
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch {
    return undefined;
  }
  if (!value || typeof value !== "object") return undefined;
  const result = value as Record<string, unknown>;
  if (typeof result.text !== "string" || typeof result.truncated !== "boolean") return undefined;
  if (result.pages !== undefined && typeof result.pages !== "number") return undefined;
  if (result.noText !== undefined && result.noText !== true) return undefined;
  if (result.extra !== undefined && (!result.extra || typeof result.extra !== "object")) {
    return undefined;
  }
  return result as unknown as ExtractionResult;
}
