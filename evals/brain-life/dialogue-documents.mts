// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { z } from "zod";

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
const error = z.object({ kind: z.literal("error") });
const search = z.object({ kind: z.literal("search.results"), results: z.array(reference) });
const read = z.object({
  kind: z.literal("document"),
  ref: reference,
  document: z.object({ id, sourceId: id.optional(), knowledgeContext: context.optional() }),
  neighbors: z.array(reference).optional(),
});
const cite = z.object({ kind: z.literal("annotate.recorded"), ref: reference, documentId: id });
const result = z.discriminatedUnion("kind", [
  error,
  search,
  read,
  cite,
  z.object({ kind: z.literal("search.batch"), items: z.array(z.union([search, error])) }),
  z.object({ kind: z.literal("document.batch"), items: z.array(z.union([read, error])) }),
  z.object({ kind: z.literal("annotate.batch"), items: z.array(z.union([cite, error])) }),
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
  root: { documentId: string; nodeId: string; sourceId: string; content: string },
) {
  if (!originalSource || root.sourceId === originalSource)
    throw Error("Ambiguous dialogue documents");
  return buildRoster(
    rows,
    () => originalSource,
    new Map([[root.documentId, { ...root, kind: "root" }]]),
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
  function checkResult(tool: string, raw: unknown, fail: Fail = reject) {
    const parsed = result.safeParse(raw);
    if (!parsed.success) fail("result-shape");
    const batch = parsed.data;
    for (const item of "items" in batch ? batch.items : [batch]) {
      if (item.kind === "error") continue;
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
  }
  function checkBody(key: string, body: string, fail: Fail) {
    const row = lookup(key, fail);
    if (!(row?.content ?? projections.get(key)?.content)?.includes(body)) fail("read-body");
    return row;
  }
  return { lookup, checkRef, checkResult, checkBody };
}
export type DialogueDocuments = ReturnType<typeof dialogueDocuments>;
