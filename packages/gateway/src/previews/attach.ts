// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import type { DocumentPreviewService } from "./service.js";
import type { DocumentPreviewRef } from "./store.js";

/** The bulk lookup a response needs to name the pictures of its documents. */
export type PreviewLookup = Pick<DocumentPreviewService, "refsFor">;

/**
 * Attach to each row the `preview` of the document it names, where that
 * document has one; every other row is unchanged. One lookup for all rows.
 */
export function withPreviews<T extends object>(
  rows: T[],
  previews: PreviewLookup | undefined,
  documentId: (row: T) => string | null,
): Array<T & { preview?: DocumentPreviewRef }> {
  if (!previews || rows.length === 0) return rows;
  const refs = previews.refsFor(rows.map(documentId).filter((id) => id !== null));
  return rows.map((row) => {
    const id = documentId(row);
    const preview = id === null ? undefined : refs.get(id);
    return preview ? { ...row, preview } : row;
  });
}
