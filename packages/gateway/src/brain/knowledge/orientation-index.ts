// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import type Database from "better-sqlite3";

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
