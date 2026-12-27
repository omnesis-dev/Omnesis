// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { z } from "zod";
import {
  MAX_ORIGINAL_SEEDS,
  MAX_RELATED,
  type RelatedOriginals,
  type LinkedOriginal,
} from "../brain/knowledge/related-originals.js";
import {
  routingTerms,
  routingReferences,
  isRoutingReference,
} from "../brain/knowledge/cue-index.js";
import { isCognitionAuthoredDocument } from "../brain/cognition-authored.js";
import type { SearchPort, SearchPortResult, ToolContext, ToolHandle } from "@omnesis/agent";
import type { DocRef } from "@omnesis/core";

const args = z.strictObject({
  question: z.string().trim().min(1).max(640),
  subjects: z
    .array(z.string().trim().min(1).max(160))
    .max(2)
    .optional()
    .describe(
      "Up to two short, distinct search phrases naming the subjects. Use the language of the source when possible. For comparisons, use one phrase per subject.",
    ),
  alreadyRead: z
    .array(z.string().min(1).max(512))
    .max(8)
    .optional()
    .describe(
      "For a targeted follow-up, skip up to eight document ids already read this turn. They can still lead to other records.",
    ),
  limit: z.number().int().min(1).max(8).optional(),
});

type Request = z.infer<typeof args>;
type Candidate = { ref: DocRef; score: number; passage: number; codes: Set<string>; name: string };

const shortFiller = new Set(
  "the and our for you but can has her him she not had was who its how out now did are any ask got all why his get use way new one two".split(
    " ",
  ),
);
const words = (value: string) =>
  [
    ...routingTerms(value),
    ...(value.match(/(?<![\p{L}\p{N}])(?:\p{N}{2,4}|\p{L}{3})(?![\p{L}\p{N}])/gu) ?? [])
      .slice(0, 32)
      .map((s) => s.toLowerCase())
      .filter((t) => !shortFiller.has(t)),
  ].map((t) => t.normalize("NFKD").replace(/\p{M}/gu, ""));
const overlap = (a: Set<string>, b: Set<string>) => [...a].filter((t) => b.has(t)).length;

function originals(rows: readonly DocRef[]) {
  // Assistant text, summaries and loop projections may help navigation in
  // ordinary search. Do not answer from copies or use them to expand a hunt.
  return rows.filter((ref) => !isCognitionAuthoredDocument(ref.sourceId, ref.documentType));
}

/** Collect evidence without granting authority to a search snippet.
 * One independent search per subject. A second hop can follow a distinctive
 * title identifier into terse replies that repeat none of the question. */
export async function recallDocuments(
  port: SearchPort,
  request: Request,
  ctx: ToolContext,
  enabled = () => true,
  related?: RelatedOriginals,
) {
  const { question, subjects = [], limit = 6 } = request;
  let coverage: SearchPortResult["coverage"];
  const search = async (query: string) => {
    ctx.abortSignal?.throwIfAborted();
    if (!enabled()) throw Error("disabled");
    const result = await port.search(
      {
        query,
        literal: true,
        originalsOnly: true,
        limit: 16,
        currentConversationId: ctx.sessionId,
        ...(ctx.timeZone ? { timeZone: ctx.timeZone } : {}),
      },
      ctx.abortSignal,
    );
    ctx.abortSignal?.throwIfAborted();
    if (result.coverage && (!coverage || coverage.status === "scanned")) coverage = result.coverage;
    return originals(result.results.slice(0, 16));
  };
  const queries = [...new Set([question, ...subjects])];
  const groups = await Promise.all(queries.map(search));
  const queryTerms = new Set(words(queries.join(" ")));
  const seen = new Map<string, Candidate>();
  const add = (
    ref: DocRef,
    score: number,
    body = new Set(words(ref.snippet?.slice(0, 640) ?? "")),
  ) => {
    // Several lookups can point at different chunks of the same document.
    // Choose the passage by body overlap, independently of the title boost.
    const passage = ref.snippet && ref.snippet.trim().length >= 24 ? overlap(body, queryTerms) : -1;
    const prior = seen.get(ref.documentId);
    if (!prior) {
      const title = routingTerms(ref.title?.slice(0, 192) ?? "");
      const codes = new Set(title.filter(isRoutingReference));
      const subject = title.filter((term) => !codes.has(term));
      const name = subject.length >= 2 ? subject.join(" ") : "";
      seen.set(ref.documentId, { ref, score, passage, codes, name });
    } else {
      prior.score = Math.max(prior.score, score) + 0.5;
      if (passage > prior.passage) {
        prior.ref = ref;
        prior.passage = passage;
      }
    }
  };
  // Use only the reference itself as the second query: common words in the
  // rest of the subject swamp a short corrective reply. Preserve punctuation
  // and leading zeros for search. Compare canonical forms on the way back.
  type Lead = { code: string; query: string; score: number; group: number };
  const pivots = new Map<string, Lead>();
  const termsByGroup = queries.map((q) => new Set(words(q)));
  groups.forEach((group, index) => {
    group.forEach((ref, rank) => {
      const raw = ref.title?.slice(0, 192) ?? "";
      const title = new Set(words(raw));
      const body = new Set(words(ref.snippet?.slice(0, 640) ?? ""));
      const terms = new Set([...title, ...body]);
      const common = overlap(terms, queryTerms);
      const local = overlap(terms, termsByGroup[index]!);
      const score = 8 / (rank + 2) + common + local + overlap(title, queryTerms);
      add(ref, score, body);
      if (!local || rank >= 6) return;
      const codes = routingReferences(raw);
      if (codes.size !== 1) return;
      for (const [code, query] of codes) {
        if (query.length > 48 || queries.includes(query)) continue;
        const priority = score + (index ? 2 : 0);
        if (priority > (pivots.get(code)?.score ?? 0))
          pivots.set(code, { code, query, score: priority, group: index });
      }
    });
  });
  const paths = [...pivots.values()].sort((a, b) => b.score - a.score);
  const leads: Lead[] = [];
  for (const path of paths) {
    if (leads.length >= 2) break;
    if (!leads.length || path.group !== leads[0]!.group) leads.push(path);
  }
  if (leads.length === 1 && paths.length > 1) leads.push(paths[1]!);
  const follow = await Promise.all(leads.map((lead) => search(lead.query)));
  follow.forEach((group, i) => {
    const lead = leads[i]!;
    group.forEach((ref, rank) => {
      const title = routingTerms(ref.title ?? "");
      // A near neighbour with a different reference is not corroboration.
      if (
        !title.includes(lead.code) &&
        (title.some(isRoutingReference) || !routingTerms(ref.snippet ?? "").includes(lead.code))
      )
        return;
      add(ref, lead.score * 0.82 + 1 / (rank + 1));
    });
  });
  // Corroborating title matches boost a sparse reply within this result
  // pool. Limit credit for subject-only matches, since the title can repeat
  // on independent projects.
  const titles = new Map<string, number>();
  const refs = new Map<string, number>();
  for (const { name, codes, score } of seen.values()) {
    if (name) titles.set(name, Math.max(titles.get(name) ?? 0, score));
    if (codes.size === 1)
      for (const key of codes) refs.set(key, Math.max(refs.get(key) ?? 0, score));
  }
  for (const hit of seen.values()) {
    const combined = Math.max(
      (titles.get(hit.name) ?? 0) * 0.8,
      ...[...hit.codes].map((k) => refs.get(k) ?? 0),
    );
    hit.score = 0.5 * hit.score + 0.5 * Math.max(hit.score, combined);
  }
  const bestFirst = (a: Candidate, b: Candidate) =>
    b.score - a.score || a.ref.documentId.localeCompare(b.ref.documentId);
  const ranked = [...seen.values()].sort(bestFirst);
  if (related && enabled() && ranked.length && limit > 1) {
    const seeds = ranked.slice(0, MAX_ORIGINAL_SEEDS);
    const weights = new Map(seeds.map((hit) => [hit.ref.documentId, hit.score]));
    const ids = Array.from(weights.keys());
    const suggestions = await linked(related, ids);
    ctx.abortSignal?.throwIfAborted();
    for (const { from, edge, ref } of suggestions.slice(0, MAX_ORIGINAL_SEEDS * MAX_RELATED)) {
      const origin = weights.get(from);
      if (!origin || isCognitionAuthoredDocument(ref.sourceId, ref.documentType)) continue;
      const weight = edge === "replies-to" || edge === "succeeds" ? 0.92 : 0.55;
      // A structural pointer adds no independent text evidence. Repeated
      // links must not stack a second search-hit bonus.
      const known = seen.get(ref.documentId);
      if (known) known.score = Math.max(known.score, origin * weight);
      else add(ref, origin * weight);
    }
  }
  const pool = related ? [...seen.values()].sort(bestFirst) : ranked;
  const selected: string[] = [];
  const prior = new Set(request.alreadyRead);
  const bodies = new Set<string>();
  function take(ref: DocRef | undefined) {
    if (
      !ref ||
      selected.length >= limit ||
      selected.includes(ref.documentId) ||
      prior.has(ref.documentId)
    )
      return;
    const signature = ref.snippet?.trim().replace(/\s+/g, " ").slice(0, 300);
    if (signature && signature.length >= 48) {
      const key = [ref.sourceId, ref.title, signature, ref.ts].join("\n");
      if (bodies.has(key)) return;
      bodies.add(key);
    }
    selected.push(ref.documentId);
    return true;
  }
  // A comparison needs a witness from each distinct subquery.
  for (const group of groups.slice(1)) {
    for (const ref of group) if (take(ref)) break;
  }
  for (const row of pool) take(row.ref);
  const snippets = new Map<string, string>();
  for (const id of selected) {
    const text = seen.get(id)?.ref.snippet;
    if (text) snippets.set(id, text.slice(0, 1400));
  }
  return { ids: selected, coverage, snippets };
}

// A missing or backlogged graph cannot hold up the original result.
async function linked(related: RelatedOriginals, ids: string[]): Promise<LinkedOriginal[]> {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      related(ids),
      new Promise<LinkedOriginal[]>((resolve) => {
        timeout = setTimeout(() => resolve([]), 150);
      }),
    ]);
  } catch {
    return [];
  } finally {
    if (timeout) clearTimeout(timeout);
  }
}

/** Only installed for interactive owner turns. The canonical fetch tool
 * records exactly the returned spans for the ordinary citation protocol. */
export function recallTool(
  port: SearchPort,
  fetchMany: ToolHandle,
  enabled: () => boolean,
  related?: RelatedOriginals,
): ToolHandle {
  return {
    name: "knowledge_recall",
    schema: args,
    description:
      "Find and read a small set of original documents in one step. Use for a focused factual question, change of plan or comparison when you do not have a document id. Returns a document.batch of candidates, never a completeness guarantee. Long reads may start near a search hit. Cite partial reads with an exact quote from the returned passage. Check both omitted ends, identity, reversals and conflicting dates before answering. Use search_many for filters, follow-up or gaps.",
    async invoke(raw, ctx) {
      const parsed = args.safeParse(raw);
      if (!parsed.success)
        return {
          kind: "error",
          code: "invalid_args",
          message: "Supply a question and at most two short search phrases.",
        };
      const disabled = {
        kind: "error" as const,
        code: "recall_unavailable",
        message: "Owner recall unavailable.",
      };
      if (ctx.caller?.kind !== "operator" || !enabled()) return disabled;
      try {
        const { ids, coverage, snippets } = await recallDocuments(
          port,
          parsed.data,
          ctx,
          enabled,
          related,
        );
        if (!enabled()) return disabled;
        const scan = coverage ? { coverage } : {};
        if (!ids.length) return { kind: "document.batch", items: [], ...scan };
        // A child can finish while another is blocked on a read. Do not
        // publish its body or a receipt until the complete batch is allowed.
        const snapshot = port.originalSnapshot?.(ids);
        if (snapshot === null) return disabled;
        const commits: Array<() => void> = [];
        const result = await fetchMany.invoke(
          { documents: ids.map((documentId) => ({ documentId, maxContentChars: 2048 })) },
          {
            ...ctx,
            recallSnippets: snippets,
            deliverRecallRead: (commit) => commits.push(commit),
            onChildStart: undefined,
            onChildResult: undefined,
          },
        );
        ctx.abortSignal?.throwIfAborted();
        if (!enabled()) return disabled;
        if (result.kind !== "document.batch") return result;
        if (snapshot !== undefined && port.originalSnapshot?.(ids) !== snapshot) return disabled;
        for (const commit of commits) commit();
        return { ...result, ...scan };
      } catch {
        ctx.abortSignal?.throwIfAborted();
        return {
          kind: "error",
          code: "recall_failed",
          message: "Could not assemble evidence. Use search_many for individual searches.",
        };
      }
    },
  };
}
