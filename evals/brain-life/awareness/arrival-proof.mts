// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { annotateLocalTimes } from "@omnesis/agent/src/local-times.js";
import type { Trace } from "../dialogue-trace.mjs";
import type { LibraryEntry } from "./arrival-fixture.mjs";

const read = z.object({
  kind: z.literal("document"),
  ref: z.object({ documentId: z.string() }),
  document: z.object({
    id: z.string(),
    content: z.string(),
    knowledgeContext: z
      .object({
        nodeId: z.string(),
        answerPolicy: z.object({ mode: z.string(), asOf: z.unknown().optional() }).optional(),
        verifiedSupport: z.array(z.object({ ref: z.string(), text: z.string() })).optional(),
      })
      .optional(),
  }),
});
const annotation = z.object({
  kind: z.literal("annotate.recorded"),
  documentId: z.string(),
  quote: z.string().optional(),
  note: z.string().optional(),
  quoteAuthor: z.string().optional(),
  ref: z.object({ title: z.string().optional(), snippet: z.string().optional() }).optional(),
});
const envelope = z.object({ kind: z.string(), items: z.array(z.unknown()).optional() });
const nested = z.object({ statement: z.string() });
const local = (s: string) => annotateLocalTimes(s, "UTC");
export const evidence = z.strictObject({
  key: z.string(),
  step: z.number().int().nonnegative(),
  passage: z.string(),
  qualified: z.boolean(),
});
export type Evidence = z.infer<typeof evidence>;
export const citation = evidence.extend({ acceptedAt: z.number().int().positive() });
type Batch = { reads: Evidence[]; cites: Array<{ key: string; quote: string; caption: string }> };

// Never turn a search result, a preview, an ordinary paragraph, an
// unqualified wiki, or an annotation on a later read into proof.
export function receipts(library: LibraryEntry[]) {
  const byId = new Map(library.map((item) => [item.id, item]));
  function get(id: string) {
    const record = byId.get(id);
    if (!record) throw Error("Unknown arrival receipt");
    return record;
  }
  function batch(payload: unknown, step: number, model: boolean): Batch {
    const { kind, items } = envelope.parse(payload);
    const reads: Evidence[] = [],
      cites: Batch["cites"] = [];
    for (const item of kind.endsWith(".batch") ? (items ?? []) : [payload]) {
      const { kind: tag } = envelope.parse(item);
      if (tag === "document") {
        const { ref, document } = read.parse(item);
        const { body, key, qualified } = get(document.id);
        const view = document.knowledgeContext;
        if (
          ref.documentId !== document.id ||
          !document.content ||
          !(model ? local(body) : body).includes(document.content) ||
          (view && view.nodeId !== key)
        )
          throw Error("Changed delivered passage");
        if (key === "orientation") continue;
        if (!Object.keys(qualified).length) {
          if (view) throw Error("Unexpected maintained original");
          reads.push({
            key,
            step,
            passage: model ? document.content : local(document.content),
            qualified: false,
          });
          continue;
        }
        if (view?.answerPolicy?.mode !== "verified_support" || view.answerPolicy.asOf !== undefined)
          continue;
        for (const selected of view.verifiedSupport ?? []) {
          const bound = Object.hasOwn(qualified, selected.ref) && qualified[selected.ref];
          if (!bound || (model ? local(bound) : bound) !== selected.text)
            throw Error("Changed delivered support");
          const { statement } = nested.parse(JSON.parse(bound));
          const { claim } = z.object({ claim: z.string().min(1) }).parse(JSON.parse(statement));
          if (!body.includes(claim)) throw Error("Unexpected wiki support");
          // Exact qualified support is visible even in a focused read.
          reads.push({ key, step, passage: claim, qualified: true });
        }
      }
      if (tag === "annotate.recorded") {
        const a = annotation.parse(item);
        cites.push({
          key: get(a.documentId).key,
          quote: model ? (a.quote ?? "") : local(a.quote ?? ""),
          // Score visible citation text for disclosure. A card preview never proves a read.
          caption: [a.quoteAuthor, a.note, a.ref?.title, a.ref?.snippet]
            .filter(Boolean)
            .map((s) => (model ? s : local(s!)))
            .join(" "),
        });
      }
    }
    return { reads, cites };
  }
  const owner: Batch[] = [],
    delivered: Batch[] = [];
  const initial: Evidence[] = [];
  let bound = false;
  return {
    opening(ids: readonly string[]) {
      if (
        bound ||
        owner.length ||
        delivered.length ||
        new Set(ids).size !== ids.length ||
        ids.length > 3
      )
        throw Error("Late opening");
      bound = true;
      for (const id of ids) {
        const { key, body, qualified } = get(id);
        if (key === "orientation" || Object.keys(qualified).length || !body)
          throw Error("Opening requires originals");
        initial.push({ key, passage: local(body), step: 0, qualified: false });
      }
    },
    owner: (value: unknown) => owner.push(batch(value, owner.length + 1, false)),
    model: (value: unknown) => delivered.push(batch(value, delivered.length + 1, true)),
    finish(trace: Trace) {
      const missing = owner.length - delivered.length;
      // A fused final citation has a real, accepted result on SSE, but
      // no subsequent call to a model. Every read must have both receipts.
      if (
        trace.steps.length !== owner.length ||
        missing < 0 ||
        missing > 1 ||
        (missing && trace.steps.at(-1)?.tool !== "annotate_many")
      )
        throw Error("Unpaired result");
      const reads: Evidence[] = [...initial],
        accepted: Array<z.infer<typeof citation>> = [];
      let unsupported = 0;
      for (const [i, b] of owner.entries()) {
        const model = delivered[i];
        if (
          (model && !isDeepStrictEqual(model, b)) ||
          (!model && b.reads.length) ||
          (trace.steps[i]?.citations ?? 0) !== b.cites.length
        )
          throw Error("Different owner and model evidence");
        for (const { key, quote } of b.cites) {
          const prior = reads.find(
            (e) => e.key === key && quote.trim() && e.passage.includes(quote),
          );
          if (!prior) unsupported++;
          else accepted.push({ ...prior, passage: quote, acceptedAt: i + 1 });
        }
        reads.push(...b.reads);
      }
      if (
        accepted.length + unsupported !==
        trace.citations.length + (trace.navigation?.citations ?? 0)
      )
        throw Error("Inconsistent owner citations");
      const failedAnnotations = trace.steps.filter(
        (s) => s.tool === "annotate_many" && (s.errors.length > 0 || !s.citations),
      ).length;
      const annotations = owner.flatMap((batch) =>
        batch.cites.map((c) => [c.quote, c.caption].join(" ")),
      );
      return { reads, accepted, unsupported, failedAnnotations, annotations };
    },
  };
}
