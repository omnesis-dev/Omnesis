// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The ranked observations chosen for one morning brief. The morning recheck
 * replaces a day's list; sending the brief stamps it with the conversation
 * message that carried it, ships its observations and records independently
 * selected document references in the same transaction.
 */

import { knowledgeOwnerReadPredicate } from "../knowledge/storage-fence.js";
import { pendingRemovalClause } from "../knowledge/storage-source-fence.js";
import {
  deliveredMorningEffects,
  morningRanking,
  pendingMorningDeliveries,
  sameMorningRanking,
} from "./morning-delivery.js";
import { staleObservationSql, transitionObservation } from "./observations.js";
import type Database from "better-sqlite3";

type Db = Database.Database;

export interface MorningBriefItem {
  day: string;
  rank: number;
  observationId: string;
  runId: string;
  conversationId: string | null;
  messageId: string | null;
}

interface ItemRow {
  day: string;
  rank: number;
  observation_id: string;
  run_id: string;
  conversation_id: string | null;
  message_id: string | null;
}

function toItem(r: ItemRow): MorningBriefItem {
  return {
    day: r.day,
    rank: r.rank,
    observationId: r.observation_id,
    runId: r.run_id,
    conversationId: r.conversation_id,
    messageId: r.message_id,
  };
}

/** Revisit only the bounded morning selection. A source can be marked for
 * removal before its row disappears or its revision ledger is updated. */
export function currentMorningObservationIds(db: Db, ids: readonly string[], now: number) {
  if (!ids.length) return new Set<string>();
  const rows = db
    .prepare<[string, number], { id: string }>(
      `SELECT observations.id FROM json_each(?) selected
       CROSS JOIN observations WHERE observations.id=selected.value
       AND state IN ('live','held') AND (relevant_until IS NULL OR relevant_until>?)
       AND ${knowledgeOwnerReadPredicate(db, "observations.id")}
       AND NOT ${staleObservationSql("observations")}
       AND NOT EXISTS (
         SELECT 1 FROM observation_citations c WHERE c.observation_id=observations.id
         AND NOT EXISTS (SELECT 1 FROM documents d WHERE d.id=c.doc_id${pendingRemovalClause(db)})
       )`,
    )
    .all(JSON.stringify(ids), now);
  return new Set(rows.map((row) => row.id));
}

/** Compare the original ranking, including any items since withdrawn or
 * erased, against one snapshot just before releasing a draft. */
export function morningSelectionCurrent(
  db: Db,
  day: string,
  expected: readonly string[] | undefined,
  now: number,
): boolean {
  return db.transaction(() => {
    const ids = morningRanking(db, day);
    if (expected && !sameMorningRanking(ids, expected)) return false;
    return currentMorningObservationIds(db, ids, now).size === ids.length;
  })();
}

/**
 * Replace the unsent item list for `day`. A list already stamped with a
 * message is history and is never replaced; returns false in that case.
 */
export function replaceMorningBriefItems(
  db: Db,
  day: string,
  runId: string,
  observationIds: readonly string[],
): boolean {
  return db.transaction(() => {
    if (morningBriefSent(db, day)) return false;
    db.prepare<[string]>("DELETE FROM morning_brief_items WHERE day = ?").run(day);
    const insert = db.prepare<[string, number, string, string]>(
      "INSERT INTO morning_brief_items (day, rank, observation_id, run_id) VALUES (?, ?, ?, ?)",
    );
    observationIds.forEach((id, i) => insert.run(day, i + 1, id, runId));
    return true;
  })();
}

export function listMorningBriefItems(db: Db, day: string): MorningBriefItem[] {
  return db
    .prepare<[string], ItemRow>(
      `SELECT * FROM morning_brief_items
        WHERE day = ? AND ${knowledgeOwnerReadPredicate(db, "morning_brief_items.observation_id")}
        ORDER BY rank ASC`,
    )
    .all(day)
    .map(toItem);
}

/** The item list a sent message carried, in rank order. */
export function listMorningBriefItemsForMessage(db: Db, messageId: string): MorningBriefItem[] {
  return db
    .prepare<[string], ItemRow>(
      `SELECT * FROM morning_brief_items
        WHERE message_id = ? AND ${knowledgeOwnerReadPredicate(db, "morning_brief_items.observation_id")}
        ORDER BY rank ASC`,
    )
    .all(messageId)
    .map(toItem);
}

export interface SentMorningBrief {
  day: string;
  runId: string;
  conversationId: string;
  messageId: string;
  itemCount: number;
  sentAt: number;
}

export type MarkMorningBriefSentResult =
  { ok: true; shippedObservationIds: string[] } | { ok: false; reason: "already_sent" };

/**
 * Record that `day`'s brief was sent as `messageId`, stamp its item list and
 * ship every listed observation that is still open. At most one brief per
 * day: a second send for the same day is refused.
 */
export function markMorningBriefSent(
  db: Db,
  input: {
    day: string;
    runId: string;
    conversationId: string;
    messageId: string;
    /** Read the selection bound to this persisted message, even after a retry. */
    published?: boolean;
    referenceDocumentIds?: readonly string[];
    omittedObservationIds?: readonly string[];
  },
  now: number,
): MarkMorningBriefSentResult {
  return db.transaction((): MarkMorningBriefSentResult => {
    if (morningBriefSent(db, input.day)) return { ok: false, reason: "already_sent" };
    const delivery = input.published ? deliveredMorningEffects(db, input) : null;
    const runId = delivery?.runId ?? input.runId;
    if (input.published) {
      // A retry may have ranked other observations before it found the old
      // message. A legacy append without a receipt must affect none of them.
      replaceMorningBriefItems(db, input.day, runId, delivery?.ranked ?? []);
    }
    const items = db
      .prepare<[string], { observation_id: string }>(
        "SELECT observation_id FROM morning_brief_items WHERE day = ? ORDER BY rank",
      )
      .all(input.day);
    db.prepare(
      `INSERT INTO morning_briefs (day, run_id, conversation_id, message_id, item_count, sent_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    ).run(input.day, runId, input.conversationId, input.messageId, items.length, now);
    db.prepare("DELETE FROM morning_brief_deliveries WHERE day=?").run(input.day);
    db.prepare<[string, string, string]>(
      "UPDATE morning_brief_items SET conversation_id = ?, message_id = ? WHERE day = ?",
    ).run(input.conversationId, input.messageId, input.day);
    const insertReference = db.prepare<[string, number, string]>(
      "INSERT INTO morning_brief_references (message_id, rank, document_id) VALUES (?, ?, ?)",
    );
    const selection = input.published ? delivery : input;
    [...new Set(selection?.referenceDocumentIds ?? [])].forEach((id, index) =>
      insertReference.run(input.messageId, index + 1, id),
    );
    const shippedObservationIds: string[] = [];
    const omitted = new Set(selection?.omittedObservationIds);
    for (const row of items) {
      if (omitted.has(row.observation_id)) {
        transitionObservation(
          db,
          row.observation_id,
          { state: "dropped", reason: "suppressed" },
          now,
        );
        continue;
      }
      if (
        transitionObservation(
          db,
          row.observation_id,
          {
            state: "shipped",
            shipped: { conversationId: input.conversationId, messageId: input.messageId },
          },
          now,
        )
      )
        shippedObservationIds.push(row.observation_id);
    }
    return { ok: true, shippedObservationIds };
  })();
}

/** Original document references recorded for this exact sent brief, in selection order. */
export function listMorningBriefReferences(
  db: Db,
  brief: { day: string; messageId: string },
): string[] {
  return db
    .prepare<[string, string], { document_id: string }>(
      `SELECT r.document_id FROM morning_brief_references r
       JOIN morning_briefs b ON b.message_id = r.message_id
       WHERE b.day = ? AND b.message_id = ? ORDER BY r.rank`,
    )
    .all(brief.day, brief.messageId)
    .map((row) => row.document_id);
}

/** Whether `day`'s brief has already been sent. */
export function morningBriefSent(db: Db, day: string): boolean {
  return (
    db
      .prepare<[string], { one: number }>("SELECT 1 AS one FROM morning_briefs WHERE day = ?")
      .get(day) !== undefined
  );
}

export function getSentMorningBrief(db: Db, day: string): SentMorningBrief | null {
  const row = db
    .prepare<
      [string],
      {
        day: string;
        run_id: string;
        conversation_id: string;
        message_id: string;
        item_count: number;
        sent_at: number;
      }
    >("SELECT * FROM morning_briefs WHERE day = ?")
    .get(day);
  return row
    ? {
        day: row.day,
        runId: row.run_id,
        conversationId: row.conversation_id,
        messageId: row.message_id,
        itemCount: row.item_count,
        sentAt: row.sent_at,
      }
    : null;
}

/** The newest sent morning brief, if any. */
export function latestSentMorningBrief(db: Db): SentMorningBrief | null {
  const row = db
    .prepare<[], { day: string }>("SELECT day FROM morning_briefs ORDER BY day DESC LIMIT 1")
    .get();
  return row ? getSentMorningBrief(db, row.day) : null;
}

/** An aged-out observation leaves an outcome. An outright erasure leaves neither row. */
function erasedObservationSql(id: "i.observation_id" | "i.value") {
  return `NOT EXISTS (SELECT 1 FROM observations o WHERE o.id = ${id})
    AND NOT EXISTS (SELECT 1 FROM observation_outcomes x WHERE x.id = ${id})`;
}

/** Page by day before checking the ranked items, even if no message needs
 * redacting. A deletion behind the cursor is picked up on the next sweep. */
export function listTaintedMorningBriefs(db: Db, afterDay: string) {
  const pageSize = 8;
  const page = db
    .prepare<
      [string, number],
      { day: string; conversationId: string; messageId: string; tainted: number }
    >(
      `SELECT b.day, b.conversation_id AS conversationId, b.message_id AS messageId,
        EXISTS (SELECT 1 FROM morning_brief_items i
          WHERE i.day = b.day AND i.message_id = b.message_id AND i.conversation_id = b.conversation_id
          AND ${erasedObservationSql("i.observation_id")}) AS tainted
       FROM morning_briefs b WHERE b.day > ? ORDER BY b.day LIMIT ?`,
    )
    .all(afterDay, pageSize);
  return {
    briefs: page.filter((row) => row.tainted),
    nextDay: page.length === pageSize ? page[page.length - 1]!.day : null,
  };
}

/** An interrupted append can leave a published message with only a receipt.
 * Check its original selection, including reported omissions: the prose is
 * free text and the composer may still have mentioned an omitted item. */
export function taintedMorningDeliveries(db: Db) {
  const erased = db.prepare<[string, string, string]>(
    `SELECT 1 FROM morning_brief_deliveries d CROSS JOIN json_each(d.effects_json, '$.ranked') i
       WHERE d.day = ? AND d.conversation_id = ? AND d.message_id = ?
       AND ${erasedObservationSql("i.value")} LIMIT 1`,
  );
  return pendingMorningDeliveries(db).filter(({ day, conversationId, messageId }) =>
    erased.get(day, conversationId, messageId),
  );
}

/** Forget a redacted brief's observations and references, so it lists nothing. */
export function clearMorningBriefMessageItems(db: Db, messageId: string): number {
  return db.transaction(() => {
    const items = db
      .prepare<[string]>("DELETE FROM morning_brief_items WHERE message_id = ?")
      .run(messageId).changes;
    const references = db
      .prepare<[string]>("DELETE FROM morning_brief_references WHERE message_id = ?")
      .run(messageId).changes;
    return items + references;
  })();
}
