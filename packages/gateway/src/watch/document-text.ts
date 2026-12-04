// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { containsTerm, normalizeForMatch, type DocumentTextEvidence } from "@omnesis/watch";
import type { DocEvent } from "@omnesis/watch/journal";
import type { Db } from "../data/types.js";

/** Body reads are fenced to the journal revision, never a document's future. */
export function readWatchDocumentText(
  db: Db,
  document: DocEvent,
  terms: readonly string[] = [],
): DocumentTextEvidence | null {
  if (!document.contentHash) return null;
  const row = db
    .prepare<[string, string], { content: string }>(
      "SELECT content FROM documents WHERE id = ? AND content_hash = ?",
    )
    .get(document.docId, document.contentHash);
  if (!row) return null;
  // Normalization scans the whole body on the read worker; the gateway receives
  // only the match facts and bounded judge evidence, even for a very large file.
  const normalized = terms.length > 0 ? normalizeForMatch(row.content) : "";
  const matchedTerms = terms.filter((term) => containsTerm(normalized, term));
  const first = matchedTerms[0];
  // Match offsets on NFC text with the same punctuation/word semantics as
  // recall, so an identifier written with a different dash still gets context.
  const composed = row.content.normalize("NFC");
  const phrase = first
    ? normalizeForMatch(first).trim().split(/\s+/).join("[^\\p{L}\\p{N}]+")
    : null;
  const match = phrase
    ? new RegExp(`(?:^|[^\\p{L}\\p{N}])(${phrase})(?=$|[^\\p{L}\\p{N}])`, "iu").exec(composed)
    : null;
  const position = match ? match.index + match[0].length - match[1]!.length : 0;
  const start = Math.max(0, position - 2000);
  return {
    matchedTerms,
    excerpt: composed.slice(start, start + 8000),
    truncated: start > 0 || start + 8000 < composed.length,
  };
}
