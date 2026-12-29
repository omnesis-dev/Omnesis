// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { z } from "zod";
import type { build } from "./fixture.mjs";

const recheck = z.object({
  documentId: z.string().optional(),
  claimId: z.string(),
  action: z.enum(["check_updates", "check_dates"]),
  affects: z.array(z.string()),
});

const context = z.object({
  nodeId: z.string(),
  answerPolicy: z.object({ mode: z.string() }),
  verifiedSupport: z.array(z.object({ ref: z.string() })),
  provenance: z.object({
    claims: z.array(z.object({ id: z.string(), verification: z.string() })),
    items: z.array(
      z.object({
        claimId: z.string(),
        relation: z.string(),
        documentId: z.string(),
      }),
    ),
  }),
  chronology: z
    .object({
      timeline: z.array(z.object({ claimId: z.string(), reason: z.string().optional() })),
    })
    .optional(),
  rechecks: z.array(recheck).default([]),
});

const page = z.object({ id: z.string(), knowledgeContext: context.optional() });
type Context = z.infer<typeof context>;

export function authorized(view: Context, id: string) {
  return view.verifiedSupport.some((proof) => proof.ref === "wiki:" + view.nodeId + "#claim:" + id);
}

// Use only what the model sees. Even on a build without direct routes,
// prioritize claims which lost authority, discard context and deduplicate.
// Each batch is a set of document reads that fit one fetch_many request.
function next(layer: z.infer<typeof page>[], seen: Set<string>, useRechecks: boolean) {
  const votes = new Map<string, number>();
  function suggest(id: string, count: number) {
    if (!seen.has(id)) votes.set(id, (votes.get(id) ?? 0) + count);
  }
  for (const doc of layer) {
    const view = doc.knowledgeContext;
    if (!view) continue;
    const directed = new Set<string>();
    for (const route of useRechecks ? view.rechecks : []) {
      if (!route.documentId || route.documentId === doc.id) continue;
      suggest(route.documentId, route.affects.length);
      for (const affected of route.affects) directed.add(affected);
    }
    for (const item of view.provenance.items) {
      if (
        item.relation !== "supports" ||
        directed.has(item.claimId) ||
        authorized(view, item.claimId)
      )
        continue;
      suggest(item.documentId, 1);
    }
  }
  return [...votes.keys()].sort((a, b) => votes.get(b)! - votes.get(a)!);
}

export async function navigate(
  port: ReturnType<typeof build>["port"],
  question: string,
  useRechecks: boolean,
) {
  const began = performance.now();
  const first = await port.fetch("wiki:overview", { knowledgeFocus: { question } });
  const firstMs = performance.now() - began;
  const start = page.parse(first?.document);
  if (!start.knowledgeContext) throw Error("Missing starting wiki");
  const serialized = [JSON.stringify(first!.document)];
  let layer = [start];
  const seen = new Set([start.id]);
  const batches: z.infer<typeof page>[][] = [];
  for (let i = 0; i < 6; i++) {
    const ids = next(layer, seen, useRechecks);
    if (!ids.length) break;
    if (ids.length > 8) throw Error("Navigation exceeded the batch budget");
    layer = [];
    for (const id of ids) {
      seen.add(id);
      const hit = await port.fetch(id);
      const item = page.parse(hit?.document);
      if (item.id !== id) throw Error("Pointer did not open the requested document");
      layer.push(item);
      serialized.push(JSON.stringify(hit!.document));
    }
    batches.push(layer);
  }
  return {
    view: start.knowledgeContext,
    firstMs,
    authorities: first?.readSnapshot?.focusedAuthorities?.size ?? 0,
    firstBytes: Buffer.byteLength(serialized[0]!),
    totalBytes: serialized.reduce((n, s) => n + Buffer.byteLength(s), 0),
    serialized,
    batches,
  };
}
