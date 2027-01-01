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
import { serializeToolResultForModel } from "@omnesis/agent/src/tool-result-text.js";
import {
  projectLeads,
  type DialogueDocuments,
  type OpeningReceipt,
} from "./dialogue-documents.mjs";
import type { FinalAnnotation } from "./dialogue-protocol.mjs";

interface Read {
  id: string;
  body: string;
}
interface Step {
  tool: string;
  args: unknown;
  ms: number;
  hits: string[];
  citations?: number;
  reads: Read[];
  errors: string[];
}
interface Citation {
  id: string;
  quote?: string;
  note?: string;
  quoteAuthor?: string;
  quoteIsSelf?: boolean;
  issue?: "search-only" | "unread" | "unmatched-quote";
}
export interface Trace {
  answer: string;
  steps: Step[];
  opening?: Read[];
  openingReceipt?: OpeningReceipt;
  citations: Citation[];
  navigation?: { hits: number; reads: number; citations: number };
}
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
  documents: DialogueDocuments,
  phase?: (name: string) => void,
  onAnnotation?: (receipt: FinalAnnotation) => void,
): Promise<Trace> {
  // Record a content-free stage before cancellation can race the next turn.
  function fail(code: string): never {
    phase?.("transcript-" + code);
    throw Error("Invalid dialogue: " + code);
  }
  // Compare the three citation surfaces by gateway ID, including root
  // navigation. Only after agreement translate originals to synthetic IDs.
  const navigation = { hits: 0, reads: 0, citations: 0 };
  const opened = new Map<string, Step>();
  const steps: Step[] = [];
  const citations: Citation[] = [];
  const issues = new Map<number, NonNullable<Citation["issue"]>>();
  const panel = new Set<string>();
  let answer = "";
  const accepted: Citation[] = [];
  const decoder = new TextDecoder();
  let buffer = "";
  for (;;) {
    const chunk = await reader.read();
    if (chunk.done) fail("incomplete");
    buffer += decoder.decode(chunk.value, { stream: true });
    if (buffer.length > 8 * 1024 * 1024) fail("oversize");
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
        for (const ref of diff.added) {
          documents.checkRef(ref, fail);
          panel.add(ref.documentId);
        }
        for (const id of diff.removed) {
          documents.lookup(id, fail);
          panel.delete(id);
        }
      }
      if (payload.messageId !== messageId) continue;
      if (type === "agent.text.delta") answer += agentTextDeltaEvent.parse(payload).delta;
      if (type === "agent.tool.start") {
        const { toolCallId, tool, args } = agentToolStartEvent.parse(payload);
        if (opened.has(toolCallId)) fail("duplicate-tool");
        opened.set(toolCallId, { tool, args, ms: 0, hits: [], reads: [], errors: [] });
      }
      // Check progress frames too, but grant a receipt only on the final batch.
      if (type === "agent.tool.child.result") {
        const step =
          typeof payload.toolCallId === "string" ? opened.get(payload.toolCallId) : undefined;
        if (!step) fail("orphan-result");
        documents.checkResult(step.tool, payload.result, fail);
      }
      if (type === "agent.tool.result") {
        const { toolCallId, result, durationMs } = agentToolResultEvent.parse(payload);
        const step = opened.get(toolCallId);
        if (!step) fail("orphan-result");
        opened.delete(toolCallId);
        step.ms = durationMs;
        // Validate the raw identities before protocol projection can strip
        // them. A preview is a hit only, even if it contains the exact quote.
        const mapped = documents.checkResult(step.tool, payload.result, fail, step.args);
        if (mapped && result.kind === "document.batch") {
          const { view, leads } = projectLeads(result);
          documents.mixedReceipt?.("owner", toolCallId, view);
          for (const lead of leads)
            step.hits.push(mapped.get(lead.documentId) ?? fail("unknown-document"));
        }
        if (
          step.tool === "annotate_many" &&
          result.kind === "annotate.batch" &&
          result.items.length &&
          result.items.every((item) => item.kind === "annotate.recorded")
        ) {
          onAnnotation?.({
            id: toolCallId,
            content: serializeToolResultForModel(result, { timeZone: "UTC" }),
          });
        }
        const items =
          result.kind === "search.batch" ||
          result.kind === "document.batch" ||
          result.kind === "annotate.batch"
            ? result.items
            : [result];
        for (const item of items) {
          if (item.kind === "error") {
            step.errors.push(item.code);
            if (
              "retryDocumentId" in item &&
              typeof item.retryDocumentId === "string" &&
              item.retryDocumentId
            )
              step.hits.push(
                documents.lookup(item.retryDocumentId, fail)?.id ?? fail("unknown-document"),
              );
          }
          if (item.kind === "search.results")
            for (const hit of item.results) {
              const row = documents.lookup(hit.documentId, fail);
              if (row) step.hits.push(row.id);
              else {
                step.args = null;
                navigation.hits++;
              }
            }
          if (item.kind === "document") {
            const body = item.document.content;
            if (body === undefined) fail("read-body");
            const row = documents.checkBody(item.ref.documentId, body, fail);
            if (row) step.reads.push({ id: row.id, body });
            else {
              step.args = null;
              navigation.reads++;
            }
          }
          if (item.kind === "annotate.recorded") {
            step.citations = (step.citations ?? 0) + 1;
            if (!documents.lookup(item.documentId, fail)) step.args = null;
            accepted.push({
              id: item.documentId,
              quote: item.quote,
              note: item.note,
              quoteAuthor: item.quoteAuthor,
              quoteIsSelf: item.quoteIsSelf,
            });
          }
        }
        steps.push(step);
      }
      if (type === "agent.citation") {
        const { documentId, ref, quote, note, quoteAuthor, quoteIsSelf } =
          agentCitationEvent.parse(payload);
        if (documentId !== ref.documentId) fail("citation-reference");
        const row = documents.checkRef(ref, fail);
        const index = citations.push({ id: documentId, quote, note, quoteAuthor, quoteIsSelf }) - 1;
        if (!row) {
          navigation.citations++;
          continue;
        }
        const { id, content } = row;
        // Owner search hits can be cited directly. Record that behavior now,
        // never upgrading a citation on the strength of a later read.
        const prior = steps.filter((s) => s.reads.some((r) => r.id === id));
        const recalled = prior.some((s) => s.tool === "knowledge_recall");
        // The first provider request can already contain complete
        // originals. Only its frozen, independently checked rows count.
        const initial = documents.opening?.reads.find((r) => r.id === id);
        const openedQuote =
          !!initial && initial.body === content && !!quote?.trim() && initial.body.includes(quote);
        const matched =
          openedQuote ||
          prior.some((s) =>
            s.reads.some(
              (r) =>
                r.id === id &&
                (quote === undefined
                  ? !recalled || r.body === content
                  : quote.trim() && r.body.includes(quote)),
            ),
          );
        if (!matched) {
          // Recalled originals require a real receipt in production. Such a
          // mismatch is a contract failure even when the UI shows a citation.
          if (recalled) fail("recall-receipt");
          const issue =
            prior.length || initial
              ? "unmatched-quote"
              : steps.some((s) => s.hits.includes(id))
                ? "search-only"
                : "unread";
          issues.set(index, issue);
        }
      }
      if (type === "agent.message.end") {
        const { stopReason } = agentMessageEndEvent.parse(payload);
        if (stopReason === "tool_use") continue;
        if (stopReason !== "end_turn" || !answer.trim() || opened.size) fail("unfinished");
        if (!isDeepStrictEqual(accepted, citations)) fail("annotation-mismatch");
        if (
          panel.size !== new Set(citations.map((c) => c.id)).size ||
          citations.some((c) => !panel.has(c.id))
        )
          fail("panel-mismatch");
        const originals = citations.flatMap((entry, i) => {
          const row = documents.lookup(entry.id, fail);
          if (!row) return [];
          const original = { ...entry, id: row.id };
          const issue = issues.get(i);
          if (issue) original.issue = issue;
          return [original];
        });
        return {
          answer,
          steps,
          citations: originals,
          ...(documents.opening ? { openingReceipt: documents.opening.receipt() } : {}),
          ...(documents.opening?.reads.length ? { opening: [...documents.opening.reads] } : {}),
          ...(navigation.hits || navigation.reads || navigation.citations ? { navigation } : {}),
        };
      }
    }
  }
}

export function score(trace: Trace, gold: { id: string; anchor: string }[]) {
  const initial = trace.opening ?? [];
  const reads = [...initial, ...trace.steps.flatMap((s) => s.reads)];
  const eligible = trace.citations.filter((c) => !c.issue);
  const unproven = trace.citations.length - eligible.length + (trace.navigation?.citations ?? 0);
  const cited = new Set(eligible.map((c) => c.id));
  const needed = new Set(gold.map((g) => g.id));
  const found = gold.filter((g) =>
    reads.some((r) => r.id === g.id && r.body.includes(g.anchor)),
  ).length;
  const quoted = gold.filter((g) =>
    eligible.some((c) => c.id === g.id && c.quote?.includes(g.anchor)),
  ).length;
  return {
    tools: trace.steps.length,
    toolMs: trace.steps.reduce((sum, s) => sum + s.ms, 0),
    errors: trace.steps.flatMap((s) => s.errors).length,
    reads: reads.length,
    ...(initial.length ? { openingReads: initial.length } : {}),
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
    // Clean captures keep the exact field order and digest of earlier runs.
    ...(trace.navigation ? { navigation: trace.navigation } : {}),
    ...(unproven
      ? {
          unprovenCitations: unproven,
          searchOnlyCitations: trace.citations.filter((c) => c.issue === "search-only").length,
          unreadCitations: trace.citations.filter((c) => c.issue === "unread").length,
          unmatchedQuotes: trace.citations.filter((c) => c.issue === "unmatched-quote").length,
        }
      : {}),
  };
}
