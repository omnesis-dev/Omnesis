// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Fitting one tool result's model text inside a character budget.
 *
 * A runtime that treats an oversized tool result as something to put aside
 * (Claude Code saves it to a file and tells the model to read the file) leaves
 * a model without a file reader with nothing. Shrinking the result before it
 * leaves Omnesis keeps what fits in front of the model and says what did not.
 *
 * A batch (`search_many`, `fetch_many`, `annotate_many`) loses whole trailing
 * items: each one left out becomes a `result_too_large` error in its slot, so
 * the batch stays index-aligned with the call and schema-valid, and the model
 * can repeat just those entries. Recall also gives an omitted record's ID
 * when it fits. Anything else, or an ordinary batch whose first item
 * alone is over the budget, has its text cut, ending in a note that says how
 * much was cut and how to narrow the call.
 */

import {
  serializeToolResultForModel,
  visibleUnopenedHits,
  type ToolResultSerializationOptions,
} from "./tool-result-text.js";
import type { ToolResult } from "@omnesis/core";

/** How a result was shrunk to fit; absent when it fit as it was. */
interface ToolResultShrink {
  /** Characters the whole result would have taken. */
  originalCharacters: number;
  /** Characters the model receives. */
  deliveredCharacters: number;
  /** Trailing batch items replaced by a `result_too_large` error. */
  omittedItems: number;
  /** Whether the text itself was cut, rather than only whole items left out. */
  cut: boolean;
}

export interface BudgetedToolResult {
  /** The text the model receives. */
  text: string;
  /**
   * The result the model receives: the original, or the batch with its
   * trailing items replaced. A cut text keeps the original, which the text no
   * longer serializes in full; `shrink.cut` says so.
   */
  result: ToolResult;
  shrink?: ToolResultShrink;
}

type BatchResult = Extract<
  ToolResult,
  { kind: "search.batch" | "document.batch" | "annotate.batch" }
>;

/** The batch tool and its entry list, for telling the model what to call again. */
const BATCH_CALLS: Record<BatchResult["kind"], { tool: string; entries: string }> = {
  "search.batch": { tool: "search_many", entries: "queries" },
  "document.batch": { tool: "fetch_many", entries: "documents" },
  "annotate.batch": { tool: "annotate_many", entries: "annotations" },
};

const CUT_NOTE_RESERVE = 600;

export function fitToolResultForModel(
  result: ToolResult,
  budgetCharacters: number,
  options: ToolResultSerializationOptions & { toolName?: string } = {},
): BudgetedToolResult {
  const text = serializeToolResultForModel(result, options);
  if (text.length <= budgetCharacters) return { text, result };

  // Optional search previews must never cost a delivered document.
  if (result.kind === "document.batch" && result.unopened?.length) {
    const { unopened, ...direct } = result;
    const fitted = fitToolResultForModel(direct, budgetCharacters, options);
    // Keep all delivered reads and retry IDs. Fill only the slack, paying for
    // the JSON field and the caller's local time annotations. A raw text cut
    // is not a complete JSON envelope and cannot carry alternative hits.
    if (
      options.toolName === "knowledge_recall" &&
      !fitted.shrink?.cut &&
      fitted.result.kind === "document.batch"
    ) {
      const room = budgetCharacters - fitted.text.length - ',"unopened":'.length;
      const hits = visibleUnopenedHits(unopened, options.timeZone, room);
      if (hits.length) {
        const mixed = { ...fitted.result, unopened: hits };
        const serialized = serializeToolResultForModel(mixed, options);
        if (serialized.length <= budgetCharacters) {
          fitted.result = mixed;
          fitted.text = serialized;
        }
      }
    }
    return {
      ...fitted,
      shrink: {
        originalCharacters: text.length,
        deliveredCharacters: fitted.text.length,
        omittedItems: fitted.shrink?.omittedItems ?? 0,
        cut: fitted.shrink?.cut ?? false,
      },
    };
  }

  // Recall chooses its own documents. The caller has no list of omitted
  // document ids from which it could repeat a positional fetch_many.
  const recall = options.toolName === "knowledge_recall" && result.kind === "document.batch";
  if (isBatch(result)) {
    for (let kept = result.items.length - 1; kept >= (recall ? 0 : 1); kept--) {
      const shrunk = withTrailingItemsOmitted(result, kept, recall);
      let shrunkText = serializeToolResultForModel(shrunk, options);
      if (shrunkText.length <= budgetCharacters) {
        if (recall && shrunk.kind === "document.batch") {
          if (addRetries(result, shrunk, kept, budgetCharacters - shrunkText.length, options))
            shrunkText = serializeToolResultForModel(shrunk, options);
          else if (!kept) break;
        }
        return {
          text: shrunkText,
          result: shrunk,
          shrink: {
            originalCharacters: text.length,
            deliveredCharacters: shrunkText.length,
            omittedItems: result.items.length - kept,
            cut: false,
          },
        };
      }
    }
  }

  const advice = recall
    ? "Retry knowledge_recall with survey=true, then use fetch_many with maxContentChars and contentOffset to read the relevant documents in parts."
    : cutAdvice(result);
  const cut = cutWithNote(text, budgetCharacters, advice);
  const cutText =
    recall && cut.length > budgetCharacters ? advice.slice(0, Math.max(0, budgetCharacters)) : cut;
  return {
    text: cutText,
    result,
    shrink: {
      originalCharacters: text.length,
      deliveredCharacters: cutText.length,
      omittedItems: 0,
      cut: true,
    },
  };
}

function isBatch(result: ToolResult): result is BatchResult {
  return (
    result.kind === "search.batch" ||
    result.kind === "document.batch" ||
    result.kind === "annotate.batch"
  );
}

function omission(kind: BatchResult["kind"], kept: number, total: number, recall: boolean) {
  const { tool, entries } = BATCH_CALLS[kind];
  return {
    kind: "error" as const,
    code: "result_too_large",
    message: recall
      ? kept
        ? "Retry knowledge_recall using alreadyRead for delivered IDs."
        : "Retry knowledge_recall with survey=true."
      : `Not returned: the ${tool} result was too large to deliver whole, so only the first ` +
        `${kept} of ${total} ${entries} came back. Call ${tool} again with only the ${entries} ` +
        `from position ${kept + 1} on, fewer per call, or with smaller limits.`,
  };
}

/** Leave room for an aligned error in every other slot. If the first
 * document cannot fit with those slots, even dropping the tail would
 * leave malformed JSON and no usable continuation offset. */
export function firstDocumentBudget(limit: number, total: number): number {
  const empty = JSON.stringify({ kind: "document.batch", items: [] }).length;
  const retry = JSON.stringify(omission("document.batch", 1, total, false)).length;
  return limit - empty - (total - 1) * (retry + 1);
}

function withTrailingItemsOmitted(result: BatchResult, kept: number, recall: boolean): ToolResult {
  const total = result.items.length;
  const omitted = Array.from({ length: total - kept }, () =>
    omission(result.kind, kept, total, recall),
  );
  return { ...result, items: [...result.items.slice(0, kept), ...omitted] } as ToolResult;
}

type Documents = Extract<BatchResult, { kind: "document.batch" }>;

/** Spend only the space left after fitting the most whole originals.
 * Cheap pointers go first so one unusually long identifier cannot
 * crowd out the rest. IDs stay in typed fields for later citation checks. */
function addRetries(
  source: Documents,
  fitted: Documents,
  kept: number,
  remaining: number,
  options: ToolResultSerializationOptions,
) {
  const proposals = source.items.slice(kept).flatMap((entry, index) => {
    const retryDocumentId =
      entry.kind === "document" ? entry.ref.documentId : entry.retryDocumentId;
    const position = kept + index;
    const space = JSON.stringify(fitted.items[position]).length;
    if (!retryDocumentId || retryDocumentId.length > remaining + space) return [];
    const item = {
      kind: "error" as const,
      code: "result_too_large",
      message:
        kept && entry.kind === "document"
          ? "Use fetch_many with this ID."
          : "Use fetch_many with retryDocumentId as documentId and small maxContentChars.",
      retryDocumentId,
    };
    // Never offer a key the host would rewrite as a local date or time.
    const raw = JSON.stringify(item);
    if (serializeToolResultForModel(item, options) !== raw) return [];
    return [{ item, position, cost: raw.length - space }];
  });
  let changed = false;
  for (const { item, position, cost } of proposals.sort((a, b) => a.cost - b.cost)) {
    if (cost > remaining) break;
    fitted.items[position] = item;
    remaining -= cost;
    changed = true;
  }
  return changed;
}

function cutAdvice(result: ToolResult): string {
  if (isBatch(result)) {
    const { tool, entries } = BATCH_CALLS[result.kind];
    return `Call ${tool} with fewer ${entries} per call, a smaller limit, or, for a long document, maxContentChars and contentOffset to read it in parts.`;
  }
  return "Narrow the call: a smaller limit, fewer items, or a range of a long document.";
}

function cutWithNote(text: string, budgetCharacters: number, advice: string): string {
  const keep = Math.max(0, budgetCharacters - CUT_NOTE_RESERVE);
  let end = keep;
  const last = text.charCodeAt(end - 1);
  if (last >= 0xd800 && last <= 0xdbff) end -= 1;
  const note = JSON.stringify({
    truncated: {
      returnedCharacters: end,
      totalCharacters: text.length,
      note: `This tool result was too large to deliver whole and was cut after ${end} of its ${text.length} characters; what follows the cut is missing. ${advice}`,
    },
  });
  return `${text.slice(0, end)}\n…\n${note}`;
}
