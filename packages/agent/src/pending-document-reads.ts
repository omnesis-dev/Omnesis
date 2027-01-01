// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import type { ToolResult } from "@omnesis/core";
import type { ToolContext } from "./backend.js";

type Read = {
  call: number;
  index: number;
  commit: () => void;
} & ({ documentId: string } | { data: object });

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

  /** HTTP transports send whole structured results. CLI transports stage
   * those separately against their own serialized output and size caps. */
  httpCall(call: number) {
    const pending = this.pending;
    return {
      deliverDocumentRead: this.stage(call),
      structuredReadDelivery: {
        maxCharacters: Infinity,
        stage(data: object, commit: () => void) {
          pending.push({ call, index: 0, data, commit });
        },
      },
    };
  }

  /** These transports serialize document bodies intact. Match the actual
   * outgoing batch by position as two items can read different spans of the
   * same document. Apply receipts in model order, never completion order. */
  select(results: readonly { result: ToolResult }[]): void {
    const pending = this.pending;
    this.pending = [];
    pending.sort((a, b) => a.call - b.call || a.index - b.index);
    for (const read of pending) {
      const { call, index, commit } = read;
      const result = results[call]?.result;
      if ("data" in read) {
        if (result?.kind === "structured" && result.data === read.data) this.selected.push(commit);
        continue;
      }
      const { documentId } = read;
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
