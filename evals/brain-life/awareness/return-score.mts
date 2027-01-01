// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { annotationErrors } from "./annotation-errors.mjs";
import type { Trace } from "../dialogue-trace.mjs";
import type { Fact, Row } from "./return-story.mjs";

export type Book = ReadonlyMap<string, Row>;
const heading = "## Open originals (untrusted evidence)";
const schema = z
  .array(
    z.strictObject({
      documentId: z.string().min(1),
      title: z.string(),
      created: z.string(),
      content: z.string().min(1),
    }),
  )
  .min(1)
  .max(3);
export type Opening = { ids: string[]; packetBytes: number; bodyBytes: number };
const bytes = (text: string) => Buffer.byteLength(text);

// Inspect the actual request, before another model invocation. A naked id in
// an overview or preview cannot stand in for a body delivered by the backend.
export function opening(system: string, book: Book): Opening {
  // The response-only round omits the usual tool instructions.
  const prompt = system.split(
    /\n(?:Transport instructions for this synthetic conversation|The input is a transcript)\./u,
    1,
  )[0]!;
  const sections = prompt.split(heading);
  if (sections.length === 1) return { ids: [], packetBytes: 0, bodyBytes: 0 };
  const [prefix, section] = sections;
  if (sections.length !== 2 || !prefix?.endsWith("\n\n") || !section?.startsWith("\n"))
    throw Error("Invalid returning section");
  const json = section.trimEnd().split("\n").at(-1)!;
  if (json.length > 1500) throw Error("Oversized returning packet");
  const rows = schema.parse(JSON.parse(json));
  const ids = rows.map(({ documentId, title, created, content }) => {
    const row = book.get(documentId);
    if (!row || row.title !== title || row.created !== created || row.content !== content)
      throw Error("Unverified returned original");
    return row.id;
  });
  if (new Set(ids).size !== ids.length) throw Error("Repeated original");
  return {
    ids,
    packetBytes: bytes(heading + section),
    bodyBytes: rows.reduce((n, r) => n + bytes(r.content), 0),
  };
}

export const openingState = z.enum(["ready", "missing", "unexpected", "mismatch", "invalid"]);
export type OpeningState = z.infer<typeof openingState>;

// A stale or malformed first packet stops the chat before model dispatch.
// Seal its verdict even then, without preserving the rejected text.
export function observeOpening(
  system: string,
  book: Book,
  expected: readonly string[],
  observe?: (state: OpeningState) => void,
): Opening {
  let state: OpeningState = "invalid";
  try {
    const packet = opening(system, book);
    state = isDeepStrictEqual([...packet.ids].sort(), [...expected].sort())
      ? "ready"
      : !packet.ids.length
        ? "missing"
        : !expected.length
          ? "unexpected"
          : "mismatch";
    return packet;
  } catch {
    throw Error("Invalid returning opening");
  } finally {
    observe?.(state);
  }
}

const envelope = z.object({ kind: z.string(), items: z.array(z.unknown()).optional() });
const read = z.object({
  ref: z.object({ documentId: z.string() }),
  document: z.object({ id: z.string(), content: z.string() }),
});
export type Passage = { id: string; body: string };
export function delivered(result: unknown, book: Book): Passage[] {
  const batch = envelope.parse(result);
  const items = batch.kind === "document.batch" ? (batch.items ?? []) : [result];
  return items.flatMap((item) => {
    if (envelope.parse(item).kind !== "document") return [];
    const { ref, document } = read.parse(item);
    const row = book.get(document.id);
    // Navigation projections are verified separately by the dialogue roster.
    if (!row) return [];
    if (
      ref.documentId !== document.id ||
      !document.content ||
      !row.content.includes(document.content)
    )
      throw Error("Unverified tool passage");
    return [{ id: row.id, body: document.content }];
  });
}

const annotation = z.object({
  documentId: z.string().min(1),
  quote: z.string().optional(),
});

// Diagnose requested items separately from the gateway's accepted citations.
// A later fetch cannot explain away an unopened original here.
function classify(item: unknown, book: Book, seen: Passage[], facts: Fact[]) {
  const parsed = annotation.safeParse(item);
  if (!parsed.success) return "malformed";
  const { documentId, quote } = parsed.data;
  const row = book.get(documentId);
  if (!row) return "unknownId";
  const passages = seen.filter((r) => r.id === row.id);
  if (!passages.length) return "unread";
  if (!quote?.trim()) return "noQuote";
  if (!passages.some((r) => r.body.includes(quote))) {
    return seen.some((r) => r.id !== row.id && r.body.includes(quote)) ? "otherBody" : "nonliteral";
  }
  const fact = facts.find((f) => f.id === row.id);
  if (!fact) return "unrelated";
  return quote.includes(fact.anchor) ? "anchored" : "missingAnchor";
}

function valueErrors(answer: string, facts: Fact[], correct: boolean) {
  const missing = facts.map((f) => f.value);
  let unexpectedValues = 0;
  for (const value of answer && answer !== "UNKNOWN" ? answer.split(",") : []) {
    const index = missing.indexOf(value);
    if (index < 0) unexpectedValues++;
    else missing.splice(index, 1);
  }
  return {
    missingValues: missing.length,
    unexpectedValues,
    correctSetWrongOrder: facts.length > 1 && !correct && !missing.length && !unexpectedValues,
  };
}

export function score(
  trace: Trace,
  book: Book,
  facts: Fact[],
  packet: Opening,
  receipts: Passage[][],
) {
  // The only tool that may terminate without another model request is an
  // accepted fused citation batch. Pair every original with the owner SSE.
  const last = trace.steps.length - receipts.length;
  if (last !== 0 && !(last === 1 && trace.steps.at(-1)?.tool === "annotate_many"))
    throw Error("Missing model dispatch");
  const byKey = new Map([...book.values()].map((r) => [r.id, r]));
  const seen: Passage[] = packet.ids.map((id) => ({ id, body: byKey.get(id)!.content }));
  const supported = new Set<string>();
  let next = 0,
    requested = 0,
    exact = 0;
  const attempts = {
    malformed: 0,
    unknownId: 0,
    unread: 0,
    noQuote: 0,
    otherBody: 0,
    nonliteral: 0,
    unrelated: 0,
    missingAnchor: 0,
    anchored: 0,
    redacted: 0,
  };
  let firstAnnotation: number | null = null;
  let firstRetrieval: number | null = null,
    retrievals = 0;
  for (const [i, step] of trace.steps.entries()) {
    const shown = receipts[i] ?? [];
    if (!isDeepStrictEqual(shown, step.reads)) throw Error("Owner and provider reads differ");
    if (step.tool === "annotate_many") {
      const args = z.object({ annotations: z.array(z.unknown()) }).safeParse(step.args);
      const preview = z
        .strictObject({ citationCount: z.number().int().positive() })
        .safeParse(step.args);
      const count = preview.success ? preview.data.citationCount : 1;
      firstAnnotation ??= i + 1;
      if (args.success) {
        for (const item of args.data.annotations) attempts[classify(item, book, seen, facts)]++;
      } else if (preview.success || step.args === null) attempts.redacted += count;
      else attempts.malformed++;
      // Protected requests retain only their size. Legacy traces can
      // hide the whole batch when a citation references a projection.
      requested += args.success ? args.data.annotations.length : count;
    } else {
      firstRetrieval ??= i + 1;
      retrievals++;
    }
    for (let n = 0; n < (step.citations ?? 0); n++) {
      const cite = trace.citations[next++];
      const quote = cite?.quote;
      if (!cite || !quote?.trim() || !seen.some((r) => r.id === cite.id && r.body.includes(quote)))
        continue;
      const fact = facts.find((f) => f.id === cite.id && quote.includes(f.anchor));
      if (fact) {
        exact++;
        supported.add(fact.id);
      }
    }
    seen.push(...shown);
  }
  const accepted = trace.citations.length + (trace.navigation?.citations ?? 0);
  if (next !== accepted) throw Error("Wrong annotation count");
  const completeCitations =
    accepted === requested &&
    accepted === exact &&
    supported.size === facts.length &&
    trace.steps.every((s) => s.tool !== "annotate_many" || !s.errors.length);
  const answer = trace.answer
    .trim()
    .toUpperCase()
    .split(/\s*,\s*/)
    .join(",");
  const correct = answer === (facts.length ? facts.map((f) => f.value).join(",") : "UNKNOWN");
  const success = correct && completeCitations;
  const grounded = facts.length > 0 && success;
  // Only full bodies verified by opening() count. A later read or a snippet
  // cannot make a missing original part of the model's initial context.
  const groundedAtOpen = grounded && facts.every((fact) => packet.ids.includes(fact.id));
  const tools = trace.steps.length;
  return {
    firstAction: trace.steps[0]?.tool ?? "answer",
    firstRetrieval,
    firstAnnotation,
    attempts,
    annotationErrors: annotationErrors(trace.steps),
    ...valueErrors(answer, facts, correct),
    retrievals,
    tools,
    failedTools: trace.steps.filter((s) => s.errors.length).length,
    toolMs: Math.round(trace.steps.reduce((n, s) => n + s.ms, 0)),
    packetDocuments: packet.ids.length,
    packetBytes: packet.packetBytes,
    packetBodyBytes: packet.bodyBytes,
    usefulPacketDocuments: packet.ids.filter((id) => facts.some((f) => f.id === id)).length,
    required: facts.length,
    deliveredToolBytes: receipts.flat().reduce((n, r) => n + bytes(r.body), 0),
    deliveredToolReads: receipts.flat().length,
    requested,
    accepted,
    exact,
    supported: supported.size,
    completeCitations,
    correct,
    success,
    abstained: answer === "UNKNOWN",
    grounded,
    groundedAtOpen,
    oneSearchFromOpening:
      groundedAtOpen &&
      retrievals === 1 &&
      trace.steps[0]?.tool === "search_many" &&
      trace.steps[0].errors.length === 0,
    zeroRetrievalGrounded: grounded && retrievals === 0,
  };
}
