// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createLogger } from "@omnesis/core";
import {
  normalizeForMatch,
  scanLexical,
  type DocumentTextEvidence,
  type LexicalMatch,
} from "@omnesis/watch";
import type { DocEvent } from "@omnesis/watch/journal";
import type { Db } from "../data/types.js";

const log = createLogger("gateway").child("watch-v2:document-text");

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
  // its bounded prefix, within its step limit); the gateway receives only the
  // match facts and bounded judge evidence, even for a very large file.
  const scan = terms.length > 0 ? scanLexical({ terms, match }, row.content) : null;
  if (scan && scan.exhausted.length > 0) {
    log.warn(
      `Document ${document.docId}: ${scan.exhausted.length} watch pattern(s) reached their step limit and were read as not matching`,
    );
  }
  const matchedTerms = scan ? [...scan.terms] : [];
  const first = matchedTerms[0];
  const composed = row.content.normalize("NFC");
  // A pattern's offset is already into the composed text; a literal term's is
  // found again on it with recall's punctuation and word semantics.
  const position =
    first === undefined
      ? 0
      : match === "regex"
        ? (scan?.offset ?? 0)
        : literalPosition(composed, first);
  const start = Math.max(0, position - 2000);
  return {
    matchedTerms,
    excerpt: composed.slice(start, start + 8000),
    truncated: start > 0 || start + 8000 < composed.length,
  };
}

/** Where a matched literal term sits in the composed body, for the excerpt. */
function literalPosition(composed: string, term: string): number {
  // Match offsets on NFC text with the same punctuation/word semantics as
  // recall, so an identifier written with a different dash still gets context.
  const phrase = normalizeForMatch(term).trim().split(/\s+/).join("[^\\p{L}\\p{N}]+");
  const found = new RegExp(`(?:^|[^\\p{L}\\p{N}])(${phrase})(?=$|[^\\p{L}\\p{N}])`, "iu").exec(
    composed,
  );
  return found ? found.index + found[0].length - found[1]!.length : 0;
}
