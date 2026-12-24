// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

// Previews for a list that names documents without describing them: the
// documents an answer cites arrive as references with no `preview`.

import { useEffect, useRef, useState } from "preact/hooks";
import { getDocumentSummariesBulk } from "../api.js";

/**
 * `{ [documentId]: preview }` for the listed documents that have one, read
 * once per document in one request per change of the list. Empty until read,
 * and for a read that failed: the list then looks as it does without previews.
 */
export function useDocumentPreviews(documentIds) {
  const [previews, setPreviews] = useState({});
  const asked = useRef(new Set());
  const key = documentIds.join("\n");

  useEffect(() => {
    const missing = documentIds.filter((id) => !asked.current.has(id));
    if (missing.length === 0) return;
    for (const id of missing) asked.current.add(id);
    getDocumentSummariesBulk(missing)
      .then(({ docs }) => {
        const found = Object.entries(docs).filter(([, doc]) => doc?.preview).map(([id, doc]) => [id, doc.preview]);
        if (found.length > 0) setPreviews((known) => ({ ...known, ...Object.fromEntries(found) }));
      })
      .catch(() => {
        for (const id of missing) asked.current.delete(id);
      });
  }, [key]);

  return previews;
}
