// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { z } from "zod";
import type Database from "better-sqlite3";

type Db = Database.Database;

export function createMorningDeliveryTable(db: Db): void {
  db.exec(`CREATE TABLE IF NOT EXISTS morning_brief_deliveries (
    day TEXT PRIMARY KEY,
    run_id TEXT NOT NULL,
    conversation_id TEXT NOT NULL,
    message_id TEXT NOT NULL,
    effects_json TEXT NOT NULL,
    prepared_at INTEGER NOT NULL
  )`);
}

export interface MorningDelivery {
  day: string;
  runId: string;
  conversationId: string;
  messageId: string;
}

const effects = z.object({
  ranked: z.array(z.string()),
  omittedObservationIds: z.array(z.string()),
  referenceDocumentIds: z.array(z.string()),
});

/** Compare the complete ordered list, including entries hidden by a later change. */
export function morningRanking(db: Db, day: string) {
  return db
    .prepare<[string], { observation_id: string }>(
      "SELECT observation_id FROM morning_brief_items WHERE day=? ORDER BY rank",
    )
    .all(day)
    .map((row) => row.observation_id);
}

export function sameMorningRanking(ids: readonly string[], expected: readonly string[]) {
  return ids.length === expected.length && ids.every((id, i) => id === expected[i]);
}

/** The conversation and the observation ledger live in separate stores.
 * Keep just the IDs to apply after publication, never the text. Only the
 * conversation writer can replace an intent, after observing no such day. */
export function prepareMorningDelivery(
  db: Db,
  input: MorningDelivery & {
    rankedObservationIds: readonly string[];
    omittedObservationIds?: readonly string[];
    referenceDocumentIds?: readonly string[];
  },
  now: number,
): boolean {
  return db.transaction(() => {
    if (db.prepare("SELECT 1 FROM morning_briefs WHERE day=?").get(input.day)) return false;
    // The writer may observe a different ranking from both reader checks.
    const ranked = morningRanking(db, input.day);
    if (!sameMorningRanking(ranked, input.rankedObservationIds)) return false;
    const omitted = new Set(input.omittedObservationIds);
    const data: z.infer<typeof effects> = {
      ranked,
      omittedObservationIds: ranked.filter((id) => omitted.has(id)),
      referenceDocumentIds: [...new Set(input.referenceDocumentIds)],
    };
    db.prepare(
      `INSERT INTO morning_brief_deliveries(day,run_id,conversation_id,message_id,effects_json,prepared_at)
      VALUES (?,?,?,?,?,?) ON CONFLICT(day) DO UPDATE SET run_id=excluded.run_id,
      conversation_id=excluded.conversation_id,message_id=excluded.message_id,
      effects_json=excluded.effects_json,prepared_at=excluded.prepared_at`,
    ).run(input.day, input.runId, input.conversationId, input.messageId, JSON.stringify(data), now);
    // Failed transcript writes are safe to forget beyond the recovery window.
    db.prepare(
      `DELETE FROM morning_brief_deliveries WHERE day IN
      (SELECT day FROM morning_brief_deliveries WHERE day<>? ORDER BY day DESC LIMIT -1 OFFSET 6)`,
    ).run(input.day);
    return true;
  })();
}

/** Only a matching persisted transcript message is evidence of delivery. */
export function pendingMorningDeliveries(db: Db) {
  return db
    .prepare<[], MorningDelivery & { preparedAt: number }>(
      `
    SELECT day,run_id AS runId,conversation_id AS conversationId,message_id AS messageId,
      prepared_at AS preparedAt FROM morning_brief_deliveries ORDER BY day DESC LIMIT 7`,
    )
    .all();
}

export function deliveredMorningEffects(db: Db, message: MorningDelivery) {
  const row = db
    .prepare<[string, string, string], { run_id: string; effects_json: string }>(
      `
    SELECT run_id,effects_json FROM morning_brief_deliveries
    WHERE day=? AND conversation_id=? AND message_id=?`,
    )
    .get(message.day, message.conversationId, message.messageId);
  return row ? { runId: row.run_id, ...effects.parse(JSON.parse(row.effects_json)) } : null;
}
