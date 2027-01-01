// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import {
  docRefSchema,
  MAX_UNOPENED_CHARACTERS,
  MAX_UNOPENED_HITS,
  type ToolResult,
} from "@omnesis/core";
import { annotateLocalTimes } from "@omnesis/agent/src/local-times.js";
import { serializeToolResultForModel } from "@omnesis/agent/src/tool-result-text.js";

// Inspect only protocol identities. The model view annotates dates, compacts
// provenance and may omit or clip text. Never mine prose, notes or arbitrary
// source metadata for IDs. Only the owner event stream can prove a body read.
const id = z.string().min(1);
const pointer = z.object({ documentId: id, sourceId: id });
const reference = pointer.extend({
  breadcrumb: z.array(z.object({ documentId: id })).optional(),
  provenance: z
    .object({
      copies: z.array(pointer).optional(),
      paths: z.array(z.object({ documentIds: z.array(id) })).optional(),
      modelContext: z.object({ documents: z.array(pointer) }).optional(),
      documents: z.array(pointer).optional(),
    })
    .optional(),
});
const links = z.object({ items: z.array(z.object({ documentId: id })) });
const context = z.object({
  nodeId: id,
  kind: id,
  revision: z.unknown().optional(),
  provenance: links,
  navigation: links,
});
// A lead belongs to the outer direct recall batch only. Do not silently
// strip unexpected lead arrays from survey, annotation or child results.
const ordinary = z.object({ unopened: z.never().optional() });
const error = ordinary.extend({
  kind: z.literal("error"),
  retryDocumentId: id.optional(),
  code: z.string().optional(),
});
const search = ordinary.extend({ kind: z.literal("search.results"), results: z.array(reference) });
const read = ordinary.extend({
  kind: z.literal("document"),
  ref: reference,
  document: z.object({ id, sourceId: id.optional(), knowledgeContext: context.optional() }),
  neighbors: z.array(reference).optional(),
});
const cite = ordinary.extend({
  kind: z.literal("annotate.recorded"),
  ref: reference,
  documentId: id,
});
const options = z.object({ survey: z.boolean().optional(), includeLeads: z.boolean().optional() });
// Validate the exact preview before the next model call. The original JSON
// is sent to the model, so silently stripping an extra field is insufficient.
const instant = z.iso.datetime({ precision: 3 });
const projectedTime = z
  .string()
  .max(64)
  .refine((value) => {
    const iso = value.slice(0, 24);
    return instant.safeParse(iso).success && annotateLocalTimes(iso, "UTC") === value;
  });
const lead = docRefSchema
  .pick({
    documentId: true,
    sourceId: true,
    sourceType: true,
    documentType: true,
    title: true,
    snippet: true,
  })
  .extend({ ts: z.union([z.number(), projectedTime]).optional() })
  .strict();
const previews = z
  .array(lead)
  .max(MAX_UNOPENED_HITS)
  .refine((hits) => JSON.stringify(hits).length <= MAX_UNOPENED_CHARACTERS);
const survey = search.extend({ results: z.array(lead) });
const projectedBatch = z.object({ unopened: previews.optional() });

// UTC labels can push an entire alternative over the wire budget. Derive
// exposure from the same serialization used by the owner chat transport.
export function projectLeads(batch: Extract<ToolResult, { kind: "document.batch" }>) {
  const view: unknown = JSON.parse(serializeToolResultForModel(batch, { timeZone: "UTC" }));
  return { view, leads: projectedBatch.parse(view).unopened ?? [] };
}
// Unlike search results, this receipt is only an echo of the question
// just asked. It grants no document, citation, or accepted reply.
const choices = z.strictObject({
  question: z.string().trim().min(1).max(1000),
  choices: z
    .array(
      z.strictObject({
        label: z.string().trim().min(1).max(200),
        description: z.string().max(500).optional(),
      }),
    )
    .min(2)
    .max(6),
});
const questionError = z.strictObject({
  kind: z.literal("error"),
  code: z.string(),
  message: z.string(),
});
const clarification = z.strictObject({
  kind: z.literal("structured"),
  resultType: z.literal("conversation.clarification"),
  // Enforce limits on the posted card. Time labels can expand a
  // model-facing string beyond its original limit.
  data: z.strictObject({
    id: z.uuid(),
    question: z.string(),
    choices: z
      .array(z.strictObject({ label: z.string(), description: z.string().optional() }))
      .min(2)
      .max(6),
  }),
});
const result = z.discriminatedUnion("kind", [
  error,
  search,
  read,
  cite,
  ordinary.extend({ kind: z.literal("search.batch"), items: z.array(z.union([search, error])) }),
  z.object({
    kind: z.literal("document.batch"),
    items: z.array(z.union([read, error])),
    unopened: previews.optional(),
  }),
  ordinary.extend({ kind: z.literal("annotate.batch"), items: z.array(z.union([cite, error])) }),
]);
type Fail = (code: string) => never;
const reject: Fail = (code) => {
  throw Error("Invalid dialogue: " + code);
};
type Original = { id: string; content: string };
export type Projection = {
  nodeId: string;
  sourceId: string;
  kind: string;
  revision?: number;
  content: string;
};

/** Freeze the pre-turn roster. The only navigation exception is the one
 * system projection verified by the gateway join, never a source prefix,
 * tool-supplied alias, session ID or a document indexed during the turn. */
export function dialogueDocuments(
  rows: ReadonlyMap<string, Original>,
  originalSource: string,
  root: { documentId: string; nodeId: string; sourceId: string; content: string } | null,
) {
  if (!originalSource || root?.sourceId === originalSource)
    throw Error("Ambiguous dialogue documents");
  return buildRoster(
    rows,
    () => originalSource,
    new Map(root ? [[root.documentId, { ...root, kind: "root" }]] : []),
  );
}

/** A maintained library has several source accounts and several projections.
 * Both maps come from the same pre-turn database read. A projection can
 * guide navigation, but lookup never returns it as an original. */
export function dialogueRoster(
  documents: ReadonlyMap<string, Original & { sourceId: string }>,
  views: ReadonlyMap<string, Projection>,
) {
  return buildRoster(documents, (row) => row.sourceId, views);
}

function buildRoster<T extends Original>(
  documents: ReadonlyMap<string, T>,
  sourceOf: (row: T) => string,
  views: ReadonlyMap<string, Projection>,
) {
  const originals = new Map(
    [...documents].map(([key, row]) => [key, { row: { ...row }, source: sourceOf(row) }] as const),
  );
  const sources = new Set([...originals.values()].map((item) => item.source));
  const projections = new Map([...views].map(([key, row]) => [key, { ...row }] as const));
  for (const [key, view] of projections) {
    if (
      !key ||
      !view.nodeId ||
      !view.sourceId ||
      !view.kind ||
      sources.has(view.sourceId) ||
      originals.has(key)
    )
      throw Error("Ambiguous dialogue documents");
  }
  function lookup(key: string, fail: Fail = reject, source?: string) {
    const original = originals.get(key);
    const expected = original?.source ?? projections.get(key)?.sourceId;
    if (!expected) fail("unknown-document");
    if (source !== undefined && source !== expected) fail("source-mismatch");
    return original?.row;
  }
  function checkRef(ref: z.infer<typeof reference>, fail: Fail = reject) {
    const row = lookup(ref.documentId, fail, ref.sourceId);
    for (const item of ref.breadcrumb ?? []) lookup(item.documentId, fail);
    const p = ref.provenance;
    for (const list of [p?.copies, p?.modelContext?.documents, p?.documents])
      for (const item of list ?? []) lookup(item.documentId, fail, item.sourceId);
    for (const path of p?.paths ?? []) for (const key of path.documentIds) lookup(key, fail);
    return row;
  }
  // Run this independently before every next model call. Delivery of the
  // matching SSE frame can race the bridge, including for a denied document.
  function checkResult(
    tool: string,
    raw: unknown,
    fail: Fail = reject,
    args?: unknown,
    side: "owner" | "model" = "owner",
  ) {
    if (tool === "ask_clarification") {
      const receipt = clarification.safeParse(raw);
      if (receipt.success) {
        const posted = choices.safeParse(args);
        if (!posted.success) return fail("unexpected-result");
        const expected = { ...receipt.data, data: { id: receipt.data.data.id, ...posted.data } };
        const view =
          side === "model"
            ? JSON.parse(serializeToolResultForModel(expected, { timeZone: "UTC" }))
            : expected;
        if (!isDeepStrictEqual(receipt.data, view)) fail("unexpected-result");
        return;
      }
      if (!questionError.safeParse(raw).success) fail("result-shape");
      return;
    }
    const parsed = result.safeParse(raw);
    if (!parsed.success) fail("result-shape");
    const batch = parsed.data;
    const recall = tool === "knowledge_recall";
    const request = recall ? options.safeParse(args ?? {}).data : undefined;
    if (
      recall &&
      batch.kind !== "error" &&
      (!request ||
        (request.survey
          ? batch.kind !== "search.results"
          : batch.kind !== "document.batch" && batch.kind !== "document"))
    )
      fail("unexpected-result");
    // Survey recall uses the same compact previews. Ordinary searches
    // may still return richer references with breadcrumbs and provenance.
    if (request?.survey && batch.kind === "search.results" && !survey.safeParse(raw).success)
      fail("result-shape");
    for (const item of "items" in batch ? batch.items : [batch]) {
      if (item.kind === "error") {
        if (
          item.retryDocumentId &&
          (!recall ||
            batch.kind !== "document.batch" ||
            item.code !== "fetch_failed" ||
            !lookup(item.retryDocumentId, fail))
        )
          fail("unexpected-result");
        continue;
      }
      const valid =
        item.kind === "search.results"
          ? tool === "search_many" || tool === "knowledge_recall"
          : item.kind === "document"
            ? tool === "fetch_many" || tool === "knowledge_recall" || tool === "knowledge_fetch"
            : tool === "annotate_many";
      if (!valid) fail("unexpected-result");
      const refs = item.kind === "search.results" ? item.results : [item.ref];
      for (const ref of refs) {
        const row = checkRef(ref, fail);
        if (!row && tool === "knowledge_recall") fail("recall-navigation");
      }
      if (item.kind === "document") {
        if (item.document.id !== item.ref.documentId) fail("read-body");
        const original = lookup(item.document.id, fail, item.document.sourceId);
        if (tool === "knowledge_fetch" && original) fail("unexpected-original");
        const overlay = item.document.knowledgeContext;
        const view = projections.get(item.document.id);
        if (view?.revision !== undefined && !overlay) fail("unknown-page");
        if (overlay) {
          if (
            original ||
            !view ||
            overlay.nodeId !== view.nodeId ||
            overlay.kind !== view.kind ||
            (view.revision !== undefined && view.revision !== overlay.revision)
          )
            fail("unknown-page");
          for (const link of [...overlay.provenance.items, ...overlay.navigation.items])
            lookup(link.documentId, fail);
        }
        for (const neighbor of item.neighbors ?? []) checkRef(neighbor, fail);
      }
      if (item.kind === "annotate.recorded" && item.documentId !== item.ref.documentId)
        fail("annotation-reference");
    }
    if (batch.kind !== "document.batch") return;
    if (!request?.includeLeads) {
      if (batch.unopened) fail("unexpected-result");
      return;
    }
    // Pair receipts even if serialization omits every lead.
    const mapped = new Map<string, string>();
    const seen = new Set(
      batch.items.flatMap((item) => (item.kind === "document" ? [item.ref.documentId] : [])),
    );
    for (const ref of batch.unopened ?? []) {
      const row = checkRef(ref, fail);
      if (!row) fail("recall-navigation");
      if (seen.has(ref.documentId)) fail("duplicate-lead");
      seen.add(ref.documentId);
      mapped.set(ref.documentId, row.id);
    }
    return mapped;
  }
  function checkBody(key: string, body: string, fail: Fail) {
    const row = lookup(key, fail);
    if (!(row?.content ?? projections.get(key)?.content)?.includes(body)) fail("read-body");
    return row;
  }
  return { lookup, checkRef, checkResult, checkBody };
}
export interface OpeningReceipt {
  status: "missing" | "changed" | "no-context" | "no-candidate" | "links-only" | "opened";
  eligible: number;
}
export type DialogueDocuments = ReturnType<typeof dialogueDocuments> & {
  // Installed only for a frozen transfer fork. A generated summary
  // or a prior conversation never provides these original bodies.
  opening?: {
    observe: (system: string) => void;
    receipt: () => OpeningReceipt;
    reads: readonly { id: string; body: string }[];
  };
  mixedReceipt?: (side: "model" | "owner", callId: string, value: unknown) => void;
};

/** The SSE reader and the model bridge race. Require the same mixed batch
 * on both surfaces before sealing the turn, without persisting extra text. */
export function dialogueTurn(documents: DialogueDocuments) {
  const pending = new Map<string, { side: "model" | "owner"; value: unknown }>();
  function mixedReceipt(side: "model" | "owner", callId: string, value: unknown) {
    const prior = pending.get(callId);
    if (!prior) pending.set(callId, { side, value });
    else {
      if (prior.side === side || !isDeepStrictEqual(prior.value, value))
        throw Error("Mismatched mixed recall receipts");
      pending.delete(callId);
    }
  }
  return {
    documents: { ...documents, mixedReceipt },
    verify() {
      if (pending.size) throw Error("Missing mixed recall receipt");
    },
  };
}
