// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import {
  dispatchContext,
  notifyDispatch,
  type DispatchGuard,
  type SourcePassages,
  type TurnInput,
} from "./backend.js";

/** One transport turn. A count may measure the text, but only the final
 * generation attempt can stage a receipt. Later tool rounds can replay the
 * same current text without overwriting a newer, explicit document read. */
export class SourcePassageDelivery {
  private readonly read?: SourcePassages;
  private counted?: string;
  private pending?: ReturnType<SourcePassages>;
  private delivered?: string;

  constructor(input: TurnInput) {
    if (input.caller?.kind === "operator") this.read = input[dispatchContext]?.sourcePassages;
  }

  get enabled(): boolean {
    return !!this.read;
  }

  /** Pair the exact generation binding with its own transport. Counts,
   * comparisons and later attempts cannot replace this packet. */
  observer(guard?: DispatchGuard): (() => void) | undefined {
    if (!guard?.onDispatch) return;
    const packet = this.pending;
    return () => notifyDispatch(guard, packet);
  }

  bind(prompt: string, purpose: "count" | "compare" | "generate"): string {
    if (!this.read) return prompt;
    let packet: ReturnType<SourcePassages>;
    try {
      packet = this.read();
    } catch {
      // Losing an optional source must not expose its details in a failure.
      packet = undefined;
    }
    if (
      !packet?.section.trim() ||
      (this.delivered !== undefined && this.delivered !== packet.section)
    )
      packet = undefined;
    if (packet?.replaces !== undefined) {
      const block = packet.replaces;
      const at = prompt.indexOf(block);
      if (!block.trim() || at === -1 || prompt.lastIndexOf(block) !== at) packet = undefined;
    }
    if (purpose === "count") this.counted = packet?.section ?? "";
    if (purpose === "generate") {
      // A replacement arriving after the last count cannot borrow its budget.
      if (this.counted !== undefined && packet?.section !== this.counted) packet = undefined;
      this.pending = packet;
    }
    // A document may contain literal replacement tokens such as $&.
    if (packet?.replaces) return prompt.replace(packet.replaces, () => packet.section);
    return packet ? prompt + "\n\n" + packet.section : prompt;
  }

  confirm(complete: boolean, signal?: AbortSignal): void {
    const packet = this.pending;
    this.pending = undefined;
    if (!this.read || !complete || signal?.aborted || this.delivered !== undefined) return;
    this.delivered = packet?.section ?? "";
    try {
      packet?.confirm();
    } catch {
      throw new Error("Could not confirm source delivery.");
    }
  }
}
