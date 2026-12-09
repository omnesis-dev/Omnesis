// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import type { Db } from "./types.js";

export const ATTACHMENT_PARENT_INDEX = "idx_documents_attachment_parent";

/** Parent-only membership is evidence about a message and all its retained attachments. */
export function preserveAttachmentMembership(db: Db): void {
  db.exec(`CREATE INDEX IF NOT EXISTS ${ATTACHMENT_PARENT_INDEX}
    ON documents(id, json_extract(metadata, '$.extra.parentExternalId'))
    WHERE json_extract(metadata, '$.documentType') = 'attachment'`);
  // Earlier inventories could incorrectly mark children absent while naming
  // their parent. Discard that evidence before the first startup sweep; a
  // genuinely missing attachment can earn fresh corroboration normally.
  db.exec(`DELETE FROM document_absences WHERE document_id IN (
    SELECT id FROM documents INDEXED BY ${ATTACHMENT_PARENT_INDEX}
    WHERE json_extract(metadata, '$.documentType') = 'attachment'
  )`);
}
