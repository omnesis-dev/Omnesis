// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import type { ToolResult } from "@omnesis/core";
import type { ChatMessage } from "../backend.js";

/** Match a protected citation to previously published hits in this turn.
 * Never retain proposed quotes or unknown targets. The position flags are
 * feedback only, separate from read receipts and citation authority. */
export class CitationAttempts {
  private readonly hits = new Set<string>();
  private readonly pending = new Map<string, boolean[]>();

  see(result: ToolResult, recall: boolean) {
    const remember = (id: string) => {
      if (typeof id === "string" && id.length && id.length <= 512 && this.hits.size < 1024)
        this.hits.add(id);
    };
    if (recall && result.kind === "document.batch") {
      for (const item of result.items) if (item.kind === "document") remember(item.ref.documentId);
      for (const hit of result.unopened ?? []) remember(hit.documentId);
    } else if (result.kind === "search.results" || result.kind === "search.batch") {
      for (const item of result.kind === "search.batch" ? result.items : [result])
        if (item.kind === "search.results")
          for (const hit of item.results) remember(hit.documentId);
    }
  }

  record = (id: string, items: unknown[]) => {
    if (!this.hits.size || !items.length || items.length > 16 || this.pending.size >= 128) return;
    const matched = items.map(
      (item) =>
        !!item &&
        typeof item === "object" &&
        "documentId" in item &&
        typeof item.documentId === "string" &&
        this.hits.has(item.documentId),
    );
    if (matched.some(Boolean)) this.pending.set(id, matched);
  };

  take(id: string) {
    const positions = this.pending.get(id);
    this.pending.delete(id);
    return positions;
  }
}

/** Calls sharing an outstanding provider id can complete in either order.
 * If one is recall, keep every matching result and conservatively require
 * fresh reads for the whole group. A completed id is free for reuse. */
export class PendingToolUses {
  private readonly pending = new Map<
    string,
    { remaining: number; recall: boolean; acceptOrdinary: boolean }
  >();

  start({ toolCallId, tool }: { toolCallId: string; tool: string }): void {
    const group = this.pending.get(toolCallId);
    this.pending.set(toolCallId, {
      remaining: (group?.remaining ?? 0) + 1,
      recall: !!group?.recall || tool === "knowledge_recall",
      acceptOrdinary: true,
    });
  }

  take(id: string): "recall" | "other" | undefined {
    const group = this.pending.get(id);
    if (!group) return;
    if (--group.remaining === 0) this.pending.delete(id);
    if (group.recall) return "recall";
    // Keep counting until the last sibling completes, in case recall starts
    // in between, but preserve the single-result rule for unrelated tools.
    if (!group.acceptOrdinary) return;
    group.acceptOrdinary = false;
    return "other";
  }

  unfinished(): string[] {
    const ids: string[] = [];
    for (const [id, group] of this.pending) {
      if (!group.recall && !group.acceptOrdinary) continue;
      const count = group.recall ? group.remaining : 1;
      for (let n = 0; n < count; n++) ids.push(id);
    }
    return ids;
  }

  clear(): void {
    this.pending.clear();
  }
}

/** Older tool results remain visible even after a restart. Keep the obligation
 * to open the original this turn, never an earlier read or quoted passage.
 * Pair within one call group because providers may reuse ids in later turns. */
export function priorRecallIds(history: readonly ChatMessage[]): ReadonlySet<string> {
  const ids = new Set<string>();
  const pending = new PendingToolUses();
  for (const message of history) {
    if (message.role === "assistant") {
      for (const part of message.parts) if (part.kind === "tool_use") pending.start(part);
      continue;
    }
    for (const part of message.parts) {
      if (part.kind !== "tool_result") {
        pending.clear();
        continue;
      }
      const matched = pending.take(part.toolCallId);
      if (!matched) continue;
      const { result } = part;
      if (part.rereadCitations) {
        if (result.kind === "annotate.recorded") ids.add(result.documentId);
        if (result.kind === "annotate.batch")
          for (const item of result.items) {
            if (item.kind === "annotate.recorded") ids.add(item.documentId);
          }
      }
      if (matched !== "recall") continue;
      if (result.kind === "search.results") {
        for (const hit of result.results) ids.add(hit.documentId);
      } else if (result.kind === "document.batch") {
        for (const item of result.items) {
          if (item.kind === "document") ids.add(item.ref.documentId);
          else if (item.retryDocumentId) ids.add(item.retryDocumentId);
        }
        for (const hit of result.unopened ?? []) ids.add(hit.documentId);
      }
    }
  }
  return ids;
}
