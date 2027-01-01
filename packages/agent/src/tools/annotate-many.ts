// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * `annotate_many` — record several document citations in ONE model round-trip.
 * Wraps the singular `annotate` tool so each child reuses its ref resolution
 * and `annotate.recorded` shaping. `annotate` is a SILENT tool (no card): the
 * session synthesises one `agent.citation` event per child result, so the
 * Citations drawer and Timeline fill exactly as they do for singular annotate.
 */

import { z } from "zod";

import { runBatch, BATCH_MAX_ITEMS, type BatchChild } from "./batch.js";
import { annotateSchema, createAnnotateTool, type AnnotateToolDeps } from "./annotate.js";
import type { ToolResult } from "@omnesis/core";

import type { ToolContext, ToolHandle } from "../backend.js";
import type { CitationSourceRead, SearchPort } from "./types.js";

function batchSchema(item: ReturnType<typeof annotateSchema>) {
  return z.object({
    annotations: z
      .array(item)
      .min(1)
      .max(BATCH_MAX_ITEMS)
      .describe(
        "One or more documents to cite at once. Batch every citation for this " +
          "answer into a single call rather than annotating one at a time. Each " +
          "entry takes the same fields as a single annotate (documentId, " +
          "optional quote/quoteAuthor/note).",
      ),
  });
}

// The gateway opts into these descriptions only in owner chat with recall.
// The existing handler, read ledger and validator remain authoritative.
export function ownerRecallCitations(imageUnderstanding?: () => boolean) {
  const documentId = annotateSchema(undefined).shape.documentId.describe(
    "Canonical documentId of this passage from a current read (including knowledge_recall), Open originals or the source link on its OPEN row. Strip source: only. Use cite_record for an addressable SQL row.",
  );
  return {
    get schema() {
      return batchSchema(annotateSchema(imageUnderstanding).extend({ documentId }));
    },
    description:
      "Record all supporting citations in one batch for the Timeline. For personal facts, search_many independently before citing, even after recall. Only bodies supplied by the gateway this turn in Open originals or OPEN rows in Brain highlights count as pre-opened. Fetch unopened leads first. Pair each quote with its own ID. For a clarification, quote only what distinguishes the choices. Omit private values. Cite a read wiki for what its answerPolicy permits. Retry failed items. Acceptance records a citation without certifying a read or the claim.",
  };
}

type BatchDeps = AnnotateToolDeps & Pick<SearchPort, "originalsCurrent">;
interface PendingOriginal {
  row: CitationSourceRead;
  current: () => boolean;
  requiresBrain: boolean;
}

// A result can sit behind a sibling child or a separate tool. Check the exact
// receipts that validated the quotes, then the sources in one live snapshot.
// An expired source may be isolated, but never publish a partial set without
// checking that its survivors were current together.
function checkOriginals(
  deps: BatchDeps,
  ctx: ToolContext,
  items: ToolResult[],
  pending: Map<ToolResult, PendingOriginal>,
) {
  const allowed = new Set<ToolResult>();
  try {
    if (!ctx.abortSignal?.aborted) {
      const enabled = !deps.checkOwnerQuotes || deps.checkOwnerQuotes();
      let live = [...pending].filter(
        ([, proof]) => (enabled || !proof.requiresBrain) && proof.current(),
      );
      const check = deps.originalsCurrent;
      if (check && live.length && !check(live.map(([, proof]) => proof.row))) {
        live = live.length > 1 ? live.filter(([, proof]) => check([proof.row])) : [];
        if (live.length && !check(live.map(([, proof]) => proof.row))) live = [];
      }
      for (const [item] of live) allowed.add(item);
    }
  } catch {
    // A failed authority lookup cannot confirm any pending source.
  }
  for (const [i, item] of items.entries()) {
    if (pending.has(item) && !allowed.has(item))
      items[i] = {
        kind: "error",
        code: "citation_read_required",
        message:
          "No citation recorded. Reopen the current source with fetch_many before citing it.",
      };
  }
}

export function createAnnotateManyTool(deps: BatchDeps): ToolHandle {
  const singular = createAnnotateTool(deps);
  const schema = () => batchSchema(annotateSchema(deps.imageUnderstanding));
  return {
    name: "annotate_many",
    description:
      "Cite SEVERAL documents that informed your answer at once, in one " +
      "round-trip. Put each citation in `annotations` (documentId + optional " +
      "quote/note). Returns one recorded citation or actionable error per item, " +
      "in order. Correct any invalid documentId and retry it before answering; " +
      "only validated documents become Timeline entries and Citations-drawer cards." +
      (deps.port.requiresCitationRead
        ? " Cite only current documents explicitly fetched this turn. Batch unread IDs with fetch_many first; a fetched wiki can be cited directly without opening every source. Partial body reads require an exact quote from the observed span. A citation records observation, not semantic verification."
        : ""),
    get schema() {
      return schema();
    },
    protectPendingCitations: deps.checkOwnerQuotes,
    summarize(args: unknown): string | undefined {
      const a = (args as { annotations?: unknown[] } | null)?.annotations;
      if (!Array.isArray(a) || a.length === 0)
        return deps.checkOwnerQuotes?.() ? "0 citations" : undefined;
      return a.length === 1 ? singular.summarize?.(a[0]) : `${a.length} citations`;
    },
    async invoke(rawArgs: unknown, ctx: ToolContext): Promise<ToolResult> {
      const parsed = schema().safeParse(rawArgs);
      if (!parsed.success) {
        return {
          kind: "error",
          code: "invalid_args",
          message: parsed.error.issues[0]?.message ?? "invalid arguments",
        };
      }
      const children: BatchChild<unknown>[] = parsed.data.annotations.map((a) => ({
        args: a,
        summary: singular.summarize?.(a),
      }));
      // A later child may start after the first wave has already completed.
      // Preserve the initial privacy floor. Publication still checks live access.
      const scoped =
        ctx.caller?.kind === "operator" && deps.checkOwnerQuotes?.()
          ? { ...deps, checkOwnerQuotes: () => true }
          : deps;
      const reads = deps.citationReads;
      const pending = new Map<ToolResult, PendingOriginal>();
      const child =
        reads && ctx.caller?.kind === "operator"
          ? createAnnotateTool(scoped, (item, snapshot) => {
              const proof = reads.pinOriginal(ctx, item.documentId, snapshot);
              if (!proof) return;
              const { documentId, sourceId } = item.ref;
              pending.set(item, {
                row: {
                  documentId,
                  sourceId,
                  revision: proof.revision,
                  captionVisible: proof.captionVisible,
                  ...(proof.explicitFollowUp ? { explicitFollowUp: true } : {}),
                  ...(proof.projection ? { projection: proof.projection } : {}),
                },
                current: proof.current,
                // An explicit fetch after opt-out can satisfy a prior
                // citation without granting a new automatic read.
                requiresBrain: scoped !== deps || proof.requiresBrain,
              });
            })
          : scoped === deps
            ? singular
            : createAnnotateTool(scoped);
      // An alias may resolve to a recalled original only after the fetch.
      // The progress queue closes before the backend's publication check.
      // Never place an unchecked original (or its quote summary) there.
      // A protected batch renders once, from its checked parent result.
      const progress: Array<() => void> = [];
      const hooks: ToolContext =
        ctx.caller?.kind === "operator" && (reads || ctx.priorRecallIds)
          ? {
              ...ctx,
              onChildStart: (e) => progress.push(() => ctx.onChildStart?.(e)),
              onChildResult: (e) => progress.push(() => ctx.onChildResult?.(e)),
            }
          : ctx;
      const items = await runBatch("annotate", children, hooks, (a) => child.invoke(a, ctx));
      if (pending.size) {
        const check = () => checkOriginals(deps, ctx, items, pending);
        if (ctx.citationPublication) ctx.citationPublication.check = check;
        else check();
      } else if (
        scoped === deps &&
        !ctx.priorRecallIds &&
        !items.some((item) => item.kind === "error")
      ) {
        for (const publish of progress) publish();
      }
      return { kind: "annotate.batch", items } as ToolResult;
    },
  };
}
