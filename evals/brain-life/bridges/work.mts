// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import {
  relatedOriginals,
  type RecallFocus,
} from "@omnesis/gateway/src/brain/knowledge/related-originals.js";
import type { Database } from "better-sqlite3";

/** Replay only the local read after timing. Count executed lookups,
 * including empty ranges. Never retain names, queries or passages. */
export function measureWork(db: Database, ids: string[], focus: RecallFocus) {
  const counts = { prefixQueries: 0, sourceSlots: 0, rawMatches: 0, bodyLookups: 0, bodyBytes: 0 };
  const traced = new Proxy(db, {
    get(target, key) {
      if (key === "prepare")
        return (sql: string) => {
          if (sql.includes("idx_documents_title_source")) {
            const stmt = target.prepare<[string, string, string, number]>(sql);
            return {
              all(sources: string, label: string, end: string, limit: number) {
                const rows = stmt.all(sources, label, end, limit);
                counts.prefixQueries++;
                counts.sourceSlots += JSON.parse(sources).length;
                counts.rawMatches += rows.length;
                return rows;
              },
            };
          }
          if (sql.includes("octet_length(content)")) {
            const stmt = target.prepare<[string], { content: string }>(sql);
            return {
              get(id: string) {
                const row = stmt.get(id);
                counts.bodyLookups++;
                if (row?.content) counts.bodyBytes += Buffer.byteLength(row.content);
                return row;
              },
            };
          }
          return target.prepare(sql);
        };
      const value = Reflect.get(target, key, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  relatedOriginals(traced, ids, focus);
  if (
    counts.prefixQueries > 6 ||
    counts.sourceSlots > 192 ||
    counts.rawMatches > 24 ||
    counts.bodyLookups > 21 ||
    counts.bodyBytes > 21 * 2048
  )
    throw Error("Bridge exceeded the work budget");
  return counts;
}
