// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { toolResultHasErrors, type ToolContext } from "./backend.js";
import { PendingDocumentReads } from "./pending-document-reads.js";
import { fitToolResultForModel } from "./tool-result-budget.js";
import { serializeToolResultForModel } from "./tool-result-text.js";
import type { ToolResult } from "@omnesis/core";

// Codex echoes the *untrimmed* dynamic result even when it shortens the
// next model input. Pin its per-thread output limit. The pinned runtime
// budgets four UTF-8 bytes per token, and each JS code unit needs at most
// three bytes. Leave room for framing without depending on model defaults.
export const CODEX_TOOL_OUTPUT_TOKENS = 10_000;
const READ_CHARACTERS = 12_000;

interface Delivery {
  tool: string;
  echo?: string | true;
  success?: boolean;
  onEcho?: () => void;
  confirm?: () => void;
}

interface ReadAttempt {
  hooks: Pick<ToolContext, "deliverDocumentRead" | "structuredReadDelivery">;
  serialize(
    result: ToolResult,
    timeZone: string | undefined,
    signal?: AbortSignal,
  ): {
    result: ToolResult;
    text: string;
  };
}

/** A dynamic tool can complete before a sibling even starts. Its echo
 * proves dispatch to the app-server. Only a subsequent turn-scoped usage
 * increase closes the group. Runtimes missing either signal grant no read. */
export class CodexReadDeliveries {
  private readonly calls = new Map<string, Delivery | undefined>();

  begin(id: string | undefined, tool: string): ReadAttempt {
    const delivery: Delivery = { tool };
    // Reserve in invocation order. A duplicate id makes both replies ambiguous.
    if (id) this.calls.set(id, this.calls.has(id) ? undefined : delivery);
    const reads = new PendingDocumentReads();
    const structured: { data: object; commit: () => void; onEcho?: () => void }[] = [];
    const hooks: ReadAttempt["hooks"] = {
      deliverDocumentRead: reads.stage(0),
      structuredReadDelivery: {
        maxCharacters: READ_CHARACTERS,
        stage: (data, commit, onEcho) => structured.push({ data, commit, onEcho }),
      },
    };
    return {
      hooks,
      serialize(result: ToolResult, timeZone: string | undefined, signal?: AbortSignal) {
        const document = result.kind === "document" || result.kind === "document.batch";
        const matches =
          result.kind === "structured" ? structured.filter(({ data }) => data === result.data) : [];
        const commits = matches.map(({ commit }) => commit);
        if (!document && !commits.length)
          return { result, text: serializeToolResultForModel(result, { timeZone }) };
        const fitted = fitToolResultForModel(result, READ_CHARACTERS, { timeZone, toolName: tool });
        if (!fitted.shrink?.cut && !signal?.aborted) {
          if (document) {
            reads.select([fitted]);
            commits.push(() => reads.confirm(true));
          }
          delivery.echo = fitted.text;
          delivery.success = !toolResultHasErrors(fitted.result);
          // The app-server may request another part before usage advances.
          // Keep only the hooks, not a second copy of every page.
          const echoes = matches.flatMap(({ onEcho }) => (onEcho ? [onEcho] : []));
          if (delivery.success && echoes.length)
            delivery.onEcho = () => {
              for (const echo of echoes) echo();
            };
          delivery.confirm = () => {
            for (const commit of commits) commit();
          };
        }
        return fitted;
      },
    };
  }

  acknowledge(id: string, item: Record<string, unknown>): void {
    const delivery = this.calls.get(id);
    if (!delivery) return;
    const content = item.contentItems;
    const part: unknown = Array.isArray(content) && content.length === 1 ? content[0] : null;
    // A mixed document batch can report failure while delivering intact
    // successes. Only the successful positions selected above can commit.
    if (
      item.tool === delivery.tool &&
      item.success === delivery.success &&
      item.status === (delivery.success ? "completed" : "failed") &&
      typeof delivery.echo === "string" &&
      part &&
      typeof part === "object" &&
      "type" in part &&
      part.type === "inputText" &&
      "text" in part &&
      part.text === delivery.echo
    ) {
      delivery.echo = true;
      delivery.onEcho?.();
    } else this.calls.set(id, undefined);
  }

  advance(quiet: boolean): void {
    for (const [id, delivery] of this.calls) {
      if (!delivery) continue;
      this.calls.set(id, undefined);
      if (quiet && delivery.echo === true) delivery.confirm?.();
    }
  }
}
