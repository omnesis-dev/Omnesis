// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { activeLexicalRules } from "../../indexer/lexical-index-store.js";
import { analyze, lexicalVersion } from "../../search/lexical-versions.js";
import type { SearchPort } from "@omnesis/agent";
import type Database from "better-sqlite3";

/** The owner already found two live originals per reference. An extra
 * hit outside the search window can veto the comparison. Never infer a
 * link from a hit or return its text. Check both in one read snapshot.
 *
 * Scan only the compact token and its standalone number. Each rowid
 * join stops at three FTS results. A repeated chunk, coincidental
 * number or unsupported spelling conservatively suppresses the hint. */
export function referencePairCheck(
  index: Database.Database,
): NonNullable<SearchPort["indexedReferencePairs"]> {
  return (first, second) => {
    try {
      return index
        .transaction(() => {
          const rules = activeLexicalRules(index);
          if (!rules || !lexicalVersion(rules.version) || first[0] === second[0]) return false;
          const read = index.prepare<
            [string],
            { id: string }
          >(`SELECT c.document_id AS id FROM chunks_fts
         CROSS JOIN chunks c ON c.rowid = chunks_fts.rowid
         WHERE chunks_fts MATCH ? LIMIT 3`);
          return [first, second].every(([key, from, to]) => {
            const match = /^[a-z]{2,16}([0-9]{4,16})$/u.exec(key);
            if (!match || from === to) return false;
            const number = match[1]!;
            if (analyze(rules, key) !== key || analyze(rules, number) !== number) return false;
            const hits = read.all(`"${key}" OR "${number}"`);
            return (
              hits.length === 2 && hits.some((r) => r.id === from) && hits.some((r) => r.id === to)
            );
          });
        })
        .deferred();
    } catch {
      // An unavailable keyword index leaves ordinary recall intact.
      return false;
    }
  };
}
