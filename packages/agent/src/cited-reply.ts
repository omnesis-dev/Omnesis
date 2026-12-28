// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { z } from "zod";
import { parseToolArgs, type TurnInput } from "./backend.js";
import { serializeToolResultForModel } from "./tool-result-text.js";
import type { ToolResult } from "@omnesis/core";

const finalAnswer = z
  .string()
  .trim()
  .min(1)
  .max(32000)
  .describe(
    "When ready, submit your complete final reply here with all exact quotes in annotations, from sources read this turn. Make this the sole tool call with no separate text. The reply is sent only after every citation succeeds. If asked to continue, repair errors or give the reply normally.",
  );
const candidate = z.object({
  finalAnswer,
  annotations: z
    .array(z.object({ documentId: z.string(), quote: z.string().trim().min(1) }))
    .min(1),
});
type Proposal = z.infer<typeof candidate>;
type Parsed =
  { ok: true; args: unknown; proposal?: Proposal } | { ok: false; error: string; raw: string };

// Separate drafts before emitting events, persisting history or executing
// the tool. The answer is a provider transport field, never a tool argument.
// Drop misplaced fields as well. A malformed batch must not echo the draft.
export function parseModelCall(name: string, raw: string, offered: boolean): Parsed {
  const parsed = parseToolArgs(raw);
  if (name !== "annotate_many") return parsed.ok ? parsed : { ...parsed, raw };
  if (parsed.ok) {
    try {
      const args: unknown = raw.trim()
        ? JSON.parse(raw, (k, value: unknown) => (k === "finalAnswer" ? undefined : value))
        : {};
      const draft = candidate.safeParse(parsed.args);
      return offered && draft.success
        ? { ok: true, args, proposal: draft.data }
        : { ok: true, args };
    } catch {
      // A deeply nested value can exceed the reviver's stack.
    }
  }
  return { ok: false, error: "invalid citation batch", raw: "" };
}

// This field only reaches a continuation request. A rejected draft must
// not be mistaken for a sent answer, even if a source changed after the
// individual citations succeeded.
export function modelResult(result: ToolResult, timeZone: string | undefined, proposal?: Proposal) {
  const raw = serializeToolResultForModel(result, { timeZone });
  if (!proposal) return raw;
  return JSON.stringify({
    ...JSON.parse(raw),
    replyStatus:
      "Your draft was not sent. The citations may have changed or failed. Reopen current sources before relying on them, then answer normally.",
  });
}

// Only transports that control their tool loop offer this option. Recheck
// after the last result event with no intervening await before the text.
export function citedReply(input: TurnInput, signal?: AbortSignal) {
  const tool = input.tools.find((t) => t.name === "annotate_many");
  const enabled = tool?.canFinishWithCitations;
  const schema = tool?.schema;
  if (input.caller?.kind !== "operator" || !enabled || !(schema instanceof z.ZodObject)) return;
  try {
    if (!enabled(input, [])) return;
  } catch {
    return;
  }
  return {
    tools: input.tools.map((t) =>
      t === tool ? { ...t, schema: schema.extend({ finalAnswer: finalAnswer.optional() }) } : t,
    ),
    resolve(draft: Proposal | undefined, result: ToolResult) {
      if (!draft || signal?.aborted || result.kind !== "annotate.batch") return;
      const { annotations, finalAnswer } = draft;
      if (/<\/?think>/i.test(finalAnswer) || result.items.length !== annotations.length) return;
      const originals = [];
      for (const [i, item] of result.items.entries()) {
        if (
          item.kind !== "annotate.recorded" ||
          !item.quote?.trim() ||
          item.ref.documentId !== item.documentId ||
          item.documentId !== annotations[i]?.documentId ||
          item.quote.trim().replace(/\s+/gu, " ") !== annotations[i]?.quote.replace(/\s+/gu, " ")
        )
          return;
        originals.push({ documentId: item.documentId, sourceId: item.ref.sourceId });
      }
      try {
        if (enabled(input, originals)) return finalAnswer;
      } catch {
        // A failed optional snapshot requires an ordinary continuation.
      }
      return undefined;
    },
  };
}
