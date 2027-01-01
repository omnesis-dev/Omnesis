// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * What became of the small copy of each photo and video.
 *
 * A library is read far more quickly than its pictures can be copied, and an
 * asset is read again whenever anything about it changes. This store
 * remembers, per asset, which version of its picture was last offered and how
 * that ended, so a picture is copied once, and the ones not reached yet wait
 * here, across restarts:
 *
 * - `stored`: the gateway has it; not offered again until the picture changes.
 * - `refused`: there is no copy to make of it, or the gateway would not keep
 *   it; not offered again until the picture changes.
 * - `waiting`: not offered yet, or the last offer decided nothing. Offered
 *   once its next attempt is due, the most recently taken first.
 *
 * It holds no picture: only the asset's id, a digest of its version, when it
 * was taken and the schedule.
 */

import { createHash } from "node:crypto";
import { chmodSync } from "node:fs";
import Database from "better-sqlite3";
import type { DocumentPreviewOutcome } from "@omnesis/source-sdk";
import type { ImmichAsset } from "./types.js";

/** Seconds before a picture is offered again, by attempt; the last step repeats. */
const RETRY_BACKOFF_SEC = [60, 300, 1800, 7200, 21_600, 43_200];

export interface CopyLedgerEntry {
  assetId: string;
  version: string;
  takenMs: number;
}

interface Row {
  asset_id: string;
  version: string;
  state: "stored" | "refused" | "waiting";
  attempts: number;
  next_attempt_ms: number;
  taken_ms: number;
}

/**
 * The version of an asset's picture. The checksum is the original file's; the
 * thumbhash moves when Immich renders the picture again, as after an edit.
 */
export function copyEntry(asset: ImmichAsset): CopyLedgerEntry {
  return {
    assetId: asset.id,
    version: createHash("sha256")
      .update(`${asset.checksum ?? ""}\n${asset.thumbhash ?? ""}`)
      .digest("base64url")
      .slice(0, 22),
    takenMs: Date.parse(asset.fileCreatedAt),
  };
}

export class ImmichCopyLedger {
  private readonly db: Database.Database;

  /** Opens (and creates) the ledger at `path`; `:memory:` keeps it for the process only. */
  constructor(path: string) {
    this.db = new Database(path);
    try {
      if (path !== ":memory:") chmodSync(path, 0o600);
      this.db.pragma("journal_mode = WAL");
      this.db.pragma("synchronous = NORMAL");
      this.db.exec(`
        CREATE TABLE IF NOT EXISTS copies (
          asset_id TEXT PRIMARY KEY,
          version TEXT NOT NULL,
          state TEXT NOT NULL CHECK (state IN ('stored', 'refused', 'waiting')),
          attempts INTEGER NOT NULL,
          next_attempt_ms REAL NOT NULL,
          taken_ms REAL NOT NULL
        );
        CREATE INDEX IF NOT EXISTS copies_waiting ON copies(taken_ms DESC) WHERE state = 'waiting';
      `);
    } catch (err) {
      this.db.close();
      throw err;
    }
  }

  /** Queue the assets whose picture was never offered, or has changed since. */
  want(entries: readonly CopyLedgerEntry[]): void {
    const insert = this.db.prepare(
      `INSERT INTO copies (asset_id, version, state, attempts, next_attempt_ms, taken_ms)
       VALUES (?, ?, 'waiting', 0, 0, ?)
       ON CONFLICT(asset_id) DO UPDATE SET
         version = excluded.version, state = 'waiting', attempts = 0,
         next_attempt_ms = 0, taken_ms = excluded.taken_ms
       WHERE version <> excluded.version`,
    );
    this.db.transaction(() => {
      for (const { assetId, version, takenMs } of entries) insert.run(assetId, version, takenMs);
    })();
  }

  /** The waiting pictures whose next attempt is due, the most recently taken first. */
  due(nowMs: number, limit: number): CopyLedgerEntry[] {
    return this.db
      .prepare<[number, number], Row>(
        `SELECT * FROM copies WHERE state = 'waiting' AND next_attempt_ms <= ?
          ORDER BY taken_ms DESC LIMIT ?`,
      )
      .all(nowMs, limit)
      .map((row) => ({ assetId: row.asset_id, version: row.version, takenMs: row.taken_ms }));
  }

  /**
   * Record that these are being offered now. Each keeps waiting, with its next
   * attempt scheduled, so an offer whose answer never comes is made again.
   */
  offered(entries: readonly CopyLedgerEntry[], nowMs: number): void {
    const attempts = this.db.prepare<[string], Pick<Row, "attempts">>(
      "SELECT attempts FROM copies WHERE asset_id = ?",
    );
    const write = this.db.prepare(
      `INSERT INTO copies (asset_id, version, state, attempts, next_attempt_ms, taken_ms)
       VALUES (?, ?, 'waiting', ?, ?, ?)
       ON CONFLICT(asset_id) DO UPDATE SET
         version = excluded.version, state = 'waiting', attempts = excluded.attempts,
         next_attempt_ms = excluded.next_attempt_ms, taken_ms = excluded.taken_ms`,
    );
    this.db.transaction(() => {
      for (const { assetId, version, takenMs } of entries) {
        const made = attempts.get(assetId)?.attempts ?? 0;
        const delay = RETRY_BACKOFF_SEC[Math.min(made, RETRY_BACKOFF_SEC.length - 1)]!;
        write.run(assetId, version, made + 1, nowMs + delay * 1000, takenMs);
      }
    })();
  }

  /**
   * Take back an offer that ended before its picture was read: it counts as
   * no attempt, and the picture is due at once.
   */
  withdrawn(entries: readonly CopyLedgerEntry[]): void {
    const write = this.db.prepare(
      `UPDATE copies SET attempts = MAX(attempts - 1, 0), next_attempt_ms = 0
        WHERE asset_id = ? AND version = ? AND state = 'waiting'`,
    );
    this.db.transaction(() => {
      for (const { assetId, version } of entries) write.run(assetId, version);
    })();
  }

  /**
   * Record how an offer ended. An answer about a picture that has changed
   * since is ignored: the newer one waits for an offer of its own.
   */
  settled(entry: CopyLedgerEntry, outcome: DocumentPreviewOutcome): void {
    // One that decided nothing keeps the schedule `offered` gave it.
    if (outcome === "deferred") return;
    if (outcome === "not-found") {
      this.db
        .prepare("DELETE FROM copies WHERE asset_id = ? AND version = ?")
        .run(entry.assetId, entry.version);
      return;
    }
    this.db
      .prepare("UPDATE copies SET state = ? WHERE asset_id = ? AND version = ?")
      .run(outcome, entry.assetId, entry.version);
  }

  forget(assetIds: readonly string[]): void {
    const remove = this.db.prepare("DELETE FROM copies WHERE asset_id = ?");
    this.db.transaction(() => {
      for (const id of assetIds) remove.run(id);
    })();
  }

  /** Forget everything, for a sync that starts over. */
  clear(): void {
    this.db.exec("DELETE FROM copies");
  }

  stateOf(assetId: string): Row["state"] | undefined {
    return this.db.prepare<[string], Row>("SELECT * FROM copies WHERE asset_id = ?").get(assetId)
      ?.state;
  }

  close(): void {
    this.db.close();
  }
}
