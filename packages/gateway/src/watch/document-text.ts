// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import {
  compileWatchPattern,
  lexicalHits,
  normalizeForMatch,
  type DocumentTextEvidence,
  type LexicalMatch,
} from "@omnesis/watch";
import type { DocEvent } from "@omnesis/watch/journal";
import type { Db } from "../data/types.js";

/** Body reads are fenced to the journal revision, never a document's future. */
export function readWatchDocumentText(
  db: Db,
  document: DocEvent,
  terms: readonly string[] = [],
  match: LexicalMatch = "token",
): DocumentTextEvidence | null {
  if (!document.contentHash) return null;
  const row = db
    .prepare<[string, string], { content: string }>(
      "SELECT content FROM documents WHERE id = ? AND content_hash = ?",
    )
    .get(document.docId, document.contentHash);
  if (!row) return null;
  // Matching scans the whole body on the read worker (a pattern reads at most
  // its bounded prefix); the gateway receives only the match facts and bounded
  // judge evidence, even for a very large file.
  const matchedTerms = terms.length > 0 ? lexicalHits({ terms, match }, row.content) : [];
  const first = matchedTerms[0];
  const composed = row.content.normalize("NFC");
  const position = first === undefined ? 0 : matchPosition(composed, first, match);
  const start = Math.max(0, position - 2000);
  return {
    matchedTerms,
    excerpt: composed.slice(start, start + 8000),
    truncated: start > 0 || start + 8000 < composed.length,
  };
}

/** Where a matched term or pattern sits in the composed body, for the excerpt. */
function matchPosition(composed: string, term: string, match: LexicalMatch): number {
  if (match === "regex") {
    const compiled = compileWatchPattern(term);
    return (compiled.ok ? compiled.pattern.find(composed) : null) ?? 0;
  }
  // Match offsets on NFC text with the same punctuation/word semantics as
  // recall, so an identifier written with a different dash still gets context.
  const phrase = normalizeForMatch(term).trim().split(/\s+/).join("[^\\p{L}\\p{N}]+");
  const found = new RegExp(`(?:^|[^\\p{L}\\p{N}])(${phrase})(?=$|[^\\p{L}\\p{N}])`, "iu").exec(
    composed,
  );
  return found ? found.index + found[0].length - found[1]!.length : 0;
}
