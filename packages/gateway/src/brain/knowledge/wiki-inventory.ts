// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { serializeToolResultForModel } from "@omnesis/agent";
import { KnowledgeStorageError } from "./types.js";

/** Keep the largest common prefix that fits, including local time labels.
 * The candidate cursor can name a filtered row beyond the visible items.
 * Preserve that raw position unless we have withheld a visible candidate. */
export function fitWikiInventory<P extends { id: string }, C extends { id: string }>(
  pages: P[],
  candidates: { items: C[]; nextCursor: string | null },
  limit: number,
  maxCharacters: number,
  timeZone?: string,
) {
  const fit = (count: number) => {
    const visible = pages.slice(0, count);
    const items = candidates.items.slice(0, count);
    const data = {
      pages: visible,
      nextPage:
        visible.length < pages.length || visible.length === limit ? visible.at(-1)!.id : null,
      candidates: {
        items,
        nextCursor:
          items.length < candidates.items.length ? items.at(-1)!.id : candidates.nextCursor,
      },
    };
    return serializeToolResultForModel(
      { kind: "structured", resultType: "knowledge_list", data },
      { timeZone },
    ).length <= maxCharacters
      ? data
      : undefined;
  };
  let high = Math.max(pages.length, candidates.items.length, 1);
  const all = fit(high);
  if (all) return all;
  let low = 1;
  let best;
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    const result = fit(mid);
    if (result) {
      best = result;
      low = mid + 1;
    } else high = mid;
  }
  if (!best)
    throw new KnowledgeStorageError(
      "claim_invalid",
      "The first pair exceeds the reply limit. Read knowledge_list and knowledge_candidates separately.",
    );
  return best;
}
