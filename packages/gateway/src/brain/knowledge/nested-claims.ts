// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import type Database from "better-sqlite3";

/** The index has no rows for flat pages. The spans are markup offsets,
 * so even a child with the very same prose is strictly inside its parent.
 * Only the current paragraph's range is visited. Keep in step with
 * placementOnlyClaims when reading in memory. Assumes knowledge_claims c. */
export const placementOnlySql = `EXISTS (
 SELECT 1 FROM knowledge_claims child
 WHERE child.node_id=c.node_id AND child.parent_id IS NOT NULL
 AND child.span_start>c.span_start AND child.span_start<c.span_end AND child.span_end<c.span_end
 AND (child.modality!='observation' OR child.attribution IS NOT NULL OR
 child.valid_from IS NOT NULL OR child.valid_until IS NOT NULL OR child.epistemic_status!='asserted'
 OR EXISTS (SELECT 1 FROM knowledge_dependencies opposed WHERE opposed.node_id=child.node_id
  AND opposed.claim_id=child.id AND opposed.relation='contradicts'))
)`;

export function createNestedClaimIndex(db: Database.Database) {
  db.exec(
    "CREATE INDEX IF NOT EXISTS knowledge_nested_claims ON knowledge_claims(node_id,span_start) WHERE parent_id IS NOT NULL",
  );
}
