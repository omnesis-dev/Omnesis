// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { LEGACY_OWNER_TABLES } from "../brain/knowledge/owner-conversion.js";
import { knowledgeOwnerReadPredicate } from "../brain/knowledge/storage-fence.js";
import type { Db } from "../data/types.js";

/**
 * An edit fences the old mirror and every claim that still relies on it.
 * A review can be the only remaining record of a deleted citation, even
 * before the first mirror exists. The legacy scan visits open tasks only,
 * so a task retired before that scan needs its update too. Check the copied
 * owners. Never carry over delete requests, writer guards or queue metadata.
 */
export function restorePendingOwnerChecks(input: Db, output: Db, now: number): void {
  const owners = [...LEGACY_OWNER_TABLES, ["loop", "retired_loops"] as const]
    .map(([kind, table]) => `(c.kind='${kind}' AND EXISTS(SELECT 1 FROM ${table} WHERE id=c.id))`)
    .join(" OR ");
  const enqueue = output.prepare<[string, string, string, number]>(`
    WITH candidate(kind,id,operation) AS (VALUES(?,?,?))
    INSERT INTO knowledge_owner_changes(kind,owner_id,operation,changed_at)
    SELECT c.kind,c.id,c.operation,? FROM candidate c
    LEFT JOIN knowledge_nodes n ON n.id=c.id
    WHERE (${owners}) AND ${knowledgeOwnerReadPredicate(output, "c.id")}
      AND ((n.kind=c.kind AND n.owner_id=c.id
            AND json_extract(n.fields_json,'$.withdrawn') IS NOT 1)
        OR (n.id IS NULL
            AND (c.operation='review' OR (c.kind='loop' AND c.operation='update'
              AND NOT EXISTS(SELECT 1 FROM open_loops WHERE id=c.id)))
            AND NOT EXISTS(
              SELECT 1 FROM knowledge_nodes other WHERE other.kind=c.kind AND other.owner_id=c.id
            )))`);
  const pending = input.prepare<[], { kind: unknown; owner_id: unknown; operation: unknown }>(
    "SELECT kind,owner_id,operation FROM knowledge_owner_changes",
  );
  for (const { kind, owner_id, operation } of pending.iterate()) {
    if (typeof kind !== "string" || typeof owner_id !== "string") continue;
    if (operation === "update" || operation === "review")
      enqueue.run(kind, owner_id, operation, now);
  }
}
