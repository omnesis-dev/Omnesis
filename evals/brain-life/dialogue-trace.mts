// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import {
  agentCitationEvent,
  agentCitationsUpdateEvent,
  agentMessageEndEvent,
  agentTextDeltaEvent,
  agentToolResultEvent,
  agentToolStartEvent,
} from "@omnesis/core";

interface Read {
  id: string;
  body: string;
}
interface Step {
  tool: string;
  args: unknown;
  ms: number;
  hits: string[];
  reads: Read[];
  errors: string[];
}
interface Citation {
  id: string;
  quote?: string;
  note?: string;
  quoteAuthor?: string;
  quoteIsSelf?: boolean;
}
export interface Trace {
  answer: string;
  steps: Step[];
  citations: Citation[];
}
type Original = { id: string; content: string };
const frame = z.object({
  type: z.string(),
  payload: z.looseObject({ sessionId: z.string(), messageId: z.string().optional() }),
});

// Score only the events delivered to an owner, not the model's claimed tool
// use or the indexer's full text. Join synthetic ids only after host reads.
export async function traceDialogue(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  sessionId: string,
  messageId: string,
  originals: ReadonlyMap<string, Original>,
): Promise<Trace> {
  const lookup = (id: string) => {
    const row = originals.get(id);
    if (!row) throw Error("Unexpected document");
    return row;
  };
  const opened = new Map<string, Step>();
  const steps: Step[] = [];
  const citations: Citation[] = [];
  const panel = new Set<string>();
  let answer = "";
  const accepted: Citation[] = [];
  const decoder = new TextDecoder();
  let buffer = "";
  for (;;) {
    const chunk = await reader.read();
    if (chunk.done) throw Error("Incomplete dialogue");
    buffer += decoder.decode(chunk.value, { stream: true });
    if (buffer.length > 8 * 1024 * 1024) throw Error("Oversized event");
    let cut;
    while ((cut = buffer.indexOf("\n\n")) !== -1) {
      const line = buffer
        .slice(0, cut)
        .split("\n")
        .find((s) => s.startsWith("data:"));
      buffer = buffer.slice(cut + 2);
      if (!line) continue;
      const event = frame.safeParse(JSON.parse(line.slice(5)));
      if (!event.success) continue;
      const { type, payload } = event.data;
      if (payload.sessionId !== sessionId) continue;
      if (type === "agent.citations.update") {
        const diff = agentCitationsUpdateEvent.parse(payload);
        for (const { documentId } of diff.added) panel.add(lookup(documentId).id);
        for (const id of diff.removed) panel.delete(lookup(id).id);
      }
      if (payload.messageId !== messageId) continue;
      if (type === "agent.text.delta") answer += agentTextDeltaEvent.parse(payload).delta;
      if (type === "agent.tool.start") {
        const { toolCallId, tool, args } = agentToolStartEvent.parse(payload);
        if (opened.has(toolCallId)) throw Error("Duplicate tool");
        opened.set(toolCallId, { tool, args, ms: 0, hits: [], reads: [], errors: [] });
      }
      if (type === "agent.tool.result") {
        const { toolCallId, result, durationMs } = agentToolResultEvent.parse(payload);
        const step = opened.get(toolCallId);
        if (!step) throw Error("Orphan result");
        opened.delete(toolCallId);
        step.ms = durationMs;
        const items =
          result.kind === "search.batch" ||
          result.kind === "document.batch" ||
          result.kind === "annotate.batch"
            ? result.items
            : [result];
        for (const item of items) {
          if (item.kind === "error") step.errors.push(item.code);
          if (item.kind === "search.results")
            for (const hit of item.results) step.hits.push(lookup(hit.documentId).id);
          if (item.kind === "document") {
            const { id, content } = lookup(item.ref.documentId);
            const body = item.document.content;
            if (body === undefined || !content.includes(body)) throw Error("Unmapped read");
            step.reads.push({ id, body });
          }
          if (item.kind === "annotate.recorded")
            accepted.push({
              id: lookup(item.documentId).id,
              quote: item.quote,
              note: item.note,
              quoteAuthor: item.quoteAuthor,
              quoteIsSelf: item.quoteIsSelf,
            });
        }
        steps.push(step);
      }
      if (type === "agent.citation") {
        const { documentId, quote, note, quoteAuthor, quoteIsSelf } =
          agentCitationEvent.parse(payload);
        const id = lookup(documentId).id;
        if (
          !steps.some((step) =>
            step.reads.some((read) => read.id === id && (!quote || read.body.includes(quote))),
          )
        )
          throw Error("Citation without matching prior read");
        citations.push({ id, quote, note, quoteAuthor, quoteIsSelf });
      }
      if (type === "agent.message.end") {
        const { stopReason } = agentMessageEndEvent.parse(payload);
        if (stopReason === "tool_use") continue;
        if (
          stopReason !== "end_turn" ||
          !answer.trim() ||
          opened.size ||
          !isDeepStrictEqual(accepted, citations) ||
          panel.size !== new Set(citations.map((c) => c.id)).size ||
          citations.some((c) => !panel.has(c.id))
        )
          throw Error("Unfinished dialogue or citation mismatch");
        return { answer, steps, citations };
      }
    }
  }
}

export function score(trace: Trace, gold: { id: string; anchor: string }[]) {
  const reads = trace.steps.flatMap((s) => s.reads);
  const cited = new Set(trace.citations.map((c) => c.id));
  const needed = new Set(gold.map((g) => g.id));
  const found = gold.filter((g) =>
    reads.some((r) => r.id === g.id && r.body.includes(g.anchor)),
  ).length;
  const quoted = gold.filter((g) =>
    trace.citations.some((c) => c.id === g.id && c.quote?.includes(g.anchor)),
  ).length;
  return {
    tools: trace.steps.length,
    toolMs: trace.steps.reduce((sum, s) => sum + s.ms, 0),
    errors: trace.steps.flatMap((s) => s.errors).length,
    reads: reads.length,
    documents: new Set(reads.map((r) => r.id)).size,
    required: gold.length,
    found,
    quoted,
    cited: cited.size,
    requiredCited: [...needed].filter((id) => cited.has(id)).length,
    requiredDocuments: needed.size,
    completeRead: gold.length ? found === gold.length : null,
    completeQuotes: gold.length ? quoted === gold.length : null,
    // Literal coverage alone cannot judge correctness, intent or abstention.
    answerGrade: null,
  };
}
