// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { KNOWLEDGE_DISCOVERY_POLICY } from "./discovery-policy.js";
import type { DocumentEventProfile } from "@omnesis/source-sdk";
import type Database from "better-sqlite3";

const PREFIX = "knowledge:reply-profile:";
const END = "knowledge:reply-profile;";
type Declaration = DocumentEventProfile["messageReply"];

/** In the profile publication transaction. Collector reconnects routinely
 * rewrite unchanged profiles. Only a changed reply grammar can reveal new
 * parents. Record a high-water mark, never document ids or message keys. */
export function markReplyProfileChange(
  db: Database.Database,
  type: string,
  previous: Declaration,
  next: NonNullable<Declaration>,
  now: number,
) {
  if (
    previous &&
    previous.documentType === next.documentType &&
    previous.messageIdPath === next.messageIdPath &&
    previous.inReplyToPath === next.inReplyToPath &&
    previous.draftPath === next.draftPath
  )
    return;
  // The profile registry can also stand alone, without a Brain work store.
  if (
    db
      .prepare(
        "SELECT COUNT(*) FROM main.sqlite_schema WHERE name IN ('knowledge_checkpoints','knowledge_coverage_organization')",
      )
      .pluck()
      .get() !== 2
  )
    return;
  // Use the last settled decision, not the time the collector request
  // entered the writer queue. Replacing a marker fences an in-flight read,
  // even when two publications carry exactly the same timestamp.
  db.prepare(
    `INSERT INTO main.knowledge_checkpoints(id,value_json,revision,updated_at)
     SELECT ?,json_object('token',hex(randomblob(16)),'through',reviewed_at),1,?
     FROM main.knowledge_discovery_coverage INDEXED BY knowledge_coverage_organization
     WHERE phase='organization' AND policy_version=? AND status='gated'
     ORDER BY reviewed_at DESC LIMIT 1
     ON CONFLICT(id) DO UPDATE SET value_json=excluded.value_json,
       revision=knowledge_checkpoints.revision+1,updated_at=excluded.updated_at`,
  ).run(PREFIX + type, now, KNOWLEDGE_DISCOVERY_POLICY);
}

export interface ReplyProfileChange {
  id: string;
  token: string;
  through: number;
  sourceType: string;
}

export function pendingReplyProfile(db: Database.Database): ReplyProfileChange | undefined {
  const row = db
    .prepare<[string, string], { id: string; token: string; through: number }>(
      `SELECT id,value_json AS token,json_extract(value_json,'$.through') AS through
       FROM main.knowledge_checkpoints WHERE id>=? AND id<? ORDER BY id LIMIT 1`,
    )
    .get(PREFIX, END);
  return row && { ...row, sourceType: row.id.slice(PREFIX.length) };
}

/** One more read at the same coverage watermark. The modified value
 * fences other workers holding the previous copy, including same-tick
 * submissions. A busy page must not monopolize the checkpoint queue. */
export function refreshReplyProfile(db: Database.Database, id: string, token: string) {
  return (
    id.startsWith(PREFIX) &&
    db
      .prepare(
        `UPDATE main.knowledge_checkpoints
     SET value_json=json_set(value_json, '$.retried', 1), revision=revision+1
     WHERE id=? AND value_json=? AND json_extract(value_json, '$.retried') IS NULL`,
      )
      .run(id, token).changes === 1
  );
}

export function consumeReplyProfile(db: Database.Database, id: string, token: string) {
  return (
    id.startsWith(PREFIX) &&
    db.prepare("DELETE FROM main.knowledge_checkpoints WHERE id=? AND value_json=?").run(id, token)
      .changes === 1
  );
}
