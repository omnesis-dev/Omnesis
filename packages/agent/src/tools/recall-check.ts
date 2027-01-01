// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import type { ToolResult } from "@omnesis/core";

export function isKnowledgeRead(name: string) {
  return name === "knowledge_recall" || name === "knowledge_fetch";
}

/** One attended owner turn. A recall can return real originals and a
 * survey can look just like a search. Neither is a separate corpus check.
 * Count only a completed search batch seen by the session, never a sibling
 * that is still running, a failed request or a previous turn's history. */
export class RecallCheck {
  private lead = false;
  private searched = false;

  constructor(private readonly knowledgeSources: readonly string[]) {}

  offered() {
    this.lead = true;
  }

  observe(result: ToolResult, recall: boolean) {
    if (this.searched) return;
    if (recall) this.offered();
    else if (result.kind === "search.batch") {
      // A search made before recall can still return only maintained
      // documents. A second empty query in that batch adds no evidence.
      let completed = false;
      let sawProjection = false;
      for (const item of result.items) {
        if (item.kind !== "search.results") continue;
        completed = true;
        for (const hit of item.results) {
          if (!this.knowledgeSources.includes(hit.sourceId)) {
            this.searched = true;
            return;
          }
          sawProjection = true;
        }
      }
      if (sawProjection) this.offered();
      else this.searched = completed;
    } else if (
      (result.kind === "document.batch" &&
        result.items.some((item) => item.kind === "document" && item.document.knowledgeContext)) ||
      (result.kind === "loop.fetched" && result.loop?.knowledgeContext)
    ) {
      this.offered();
    }
  }

  get pending() {
    return this.lead && !this.searched;
  }
}

export function requireOriginalSearch(): ToolResult {
  return {
    kind: "error",
    code: "original_search_required",
    message:
      "No citations recorded. Share a useful tentative finding briefly if appropriate. Run search_many now with the user's clues and separate queries for new leads. Check decisive originals and later updates, then cite the supported answer. Respect the user's scope. If the search is blocked, explain the limit.",
  };
}
