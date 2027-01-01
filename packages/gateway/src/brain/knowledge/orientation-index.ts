// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import type Database from "better-sqlite3";

// A bounded time sample should not be filled with cancelled plans or
// history. Keep the partial predicate fixed across upgrades. The renderer
// separately checks its supported kinds and the current original.
export const activeSlot = `status='active' AND modality IN ('scheduled','asserted') AND kind<>'episode'`;

export function createOrientationSlotIndex(db: Database.Database): void {
  db.exec(`CREATE INDEX IF NOT EXISTS knowledge_brief_slots
    ON document_temporal_projections(start_ms,end_exclusive_ms) WHERE ${activeSlot}`);
}

// Keep the exact predicate in the index and the bounded read. A stale page
// may have an independently verified claim. Skip malformed legacy rows.
export const availableWiki = `kind='wiki' AND CASE
  WHEN json_valid(metadata_json) AND json_valid(fields_json) THEN
    json_extract(metadata_json,'$.activity') IS NOT 'historical'
    AND json_extract(fields_json,'$.withdrawn') IS NOT 1 END`;

export function createOrientationPageIndex(db: Database.Database): void {
  db.exec(`CREATE INDEX IF NOT EXISTS knowledge_brief_pages
    ON knowledge_nodes(updated_at DESC,id) WHERE ${availableWiki}`);
}

// Match the two accepted deadline encodings. Keep malformed legacy
// values out of the reader without making them block an upgrade.
export const deadlineLabel = `CASE WHEN json_valid(deadline_json)
  THEN substr(CASE WHEN json_type(deadline_json)='text'
    THEN json_extract(deadline_json,'$')
    ELSE json_extract(deadline_json,'$.date') END,1,10) END`;
export const ownedOpenTask = `state='open' AND ignored=0 AND (origin != 'brain' OR accepted=1)
  AND proposed_change_json IS NULL`;
export const activeDeadline = `${ownedOpenTask} AND deadline_json IS NOT NULL`;

export function createOrientationDeadlineIndex(db: Database.Database): void {
  db.exec(`CREATE INDEX IF NOT EXISTS knowledge_active_deadlines
    ON open_loops(${deadlineLabel}, importance DESC, id) WHERE ${activeDeadline};
    CREATE INDEX IF NOT EXISTS knowledge_active_plans ON open_loops(scheduled_for, importance DESC,id)
     WHERE ${ownedOpenTask} AND scheduled_for IS NOT NULL`);
}
