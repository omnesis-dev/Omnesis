// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import type { ToolResult } from "@omnesis/core";
import type { ToolContext } from "./backend.js";

interface Read {
  call: number;
  index: number;
  documentId: string;
  commit: () => void;
}

/** One transport turn. Sibling calls see only reads from earlier responses.
 * The client sees tool events before the model receives their results. */
export class PendingDocumentReads {
  private pending: Read[] = [];
  private selected: Array<() => void> = [];

  stage(call: number): NonNullable<ToolContext["deliverDocumentRead"]> {
    // Late callbacks cannot join a subsequent round.
    const pending = this.pending;
    return (documentId, commit, index = 0) => {
      pending.push({ call, index, documentId, commit });
    };
  }

  /** These transports serialize document bodies intact. Match the actual
   * outgoing batch by position as two items can read different spans of the
   * same document. Apply receipts in model order, never completion order. */
  select(results: readonly { result: ToolResult }[]): void {
    const pending = this.pending;
    this.pending = [];
    pending.sort((a, b) => a.call - b.call || a.index - b.index);
    for (const { call, index, documentId, commit } of pending) {
      const result = results[call]?.result;
      if (result?.kind !== "document.batch" && index !== 0) continue;
      const item = result?.kind === "document.batch" ? result.items[index] : result;
      if (
        item?.kind === "document" &&
        item.ref?.documentId === documentId &&
        item.document?.id === documentId
      )
        this.selected.push(commit);
    }
  }

  /** The next response confirms delivery after the transport has ruled
   * out cancellation, failed requests and detected prompt truncation. */
  confirm(complete: boolean, signal?: AbortSignal): void {
    if (complete && !signal?.aborted) for (const commit of this.selected) commit();
    this.selected = [];
  }
}
