// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Owner recall keeps the same tool, search and preview exports here.
 * Extend knowledge-recall-ranking for direct selection and rank fusion,
 * knowledge-recall-survey for bounded previews without read authority.
 * Search, structural links and delivery checks stay here.
 */
import { z } from "zod";
import {
  fitToolResultForModel,
  visibleUnopenedHits,
  type CitationReads,
  type SearchPort,
  type SearchPortResult,
  type ToolContext,
  type ToolHandle,
} from "@omnesis/agent";
import { MAX_UNOPENED_HITS, type DocRef } from "@omnesis/core";
import {
  MAX_ORIGINAL_SEEDS,
  MAX_RELATED,
  MAX_CLAIM_LEADS,
  type RecallFocus,
  type RelatedOriginals,
  type LinkedOriginal,
} from "../brain/knowledge/related-originals.js";
import {
  routingTerms,
  routingReferences,
  isRoutingReference,
} from "../brain/knowledge/cue-index.js";
import { isCognitionAuthoredDocument } from "../brain/cognition-authored.js";

import {
  chooseOriginals,
  completeBridge,
  firstMissingOriginal,
  combinedClues,
  words,
  overlap,
  type Candidate,
} from "./knowledge-recall-ranking.js";
import { MAX_SURVEY_HITS, survey } from "./knowledge-recall-survey.js";
export {
  MAX_PREVIEW_BODY_BYTES,
  MAX_SURVEY_HITS,
  surveyPassage,
} from "./knowledge-recall-survey.js";

const args = z.strictObject({
  question: z
    .string()
    .trim()
    .min(1)
    .max(640)
    .describe(
      "Keep the user’s question brief. Omit procedural instructions and unsupported assumptions.",
    ),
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
      "For a targeted follow-up, skip up to eight originals opened this turn. Search hits alone are insufficient. Skipped ids can still lead to other records.",
    ),
  limit: z.number().int().min(1).max(8).optional(),
  includeLeads: z
    .boolean()
    .optional()
    .describe(
      `Include up to ${MAX_UNOPENED_HITS} unopened alternatives from search and relevant page citations. Fetch a lead before relying on it. Ignored with survey=true.`,
    ),
  survey: z
    .boolean()
    .optional()
    .describe(
      `For a broad overview without direct reads, set true to inspect up to ${MAX_SURVEY_HITS} brief search hits instead of reading documents. Then fetch_many the decisive originals together, including any counterexample. A hit is not a read. limit controls direct reads only.`,
    ),
});

type Request = z.infer<typeof args>;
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
  now = Date.now(),
  wasDelivered: (id: string) => boolean = () => false,
) {
  const { question, subjects = [] } = request;
  const showHits = request.survey || request.includeLeads;
  const limit = request.survey ? 6 : (request.limit ?? 6);
  // A search can finish while another search or the graph lookup is
  // blocked. Before exposing snippets, recheck the versions observed at
  // each boundary. A direct recall fetches fresh text instead.
  const captured: Array<{
    ids: string[];
    revision: string | null;
    direct?: true;
    indexed?: () => boolean;
  }> = [];
  function remember(hits: DocRef[]) {
    if (!showHits || !port.originalSnapshot || !hits.length) return;
    const ids = [...new Set(hits.map((r) => r.documentId))];
    captured.push({ ids, revision: port.originalSnapshot(ids) });
  }
  let coverage: SearchPortResult["coverage"];
  const search = async (
    query: string,
    jointMatch?: (ref: DocRef) => boolean,
    signal = ctx.abortSignal,
  ) => {
    signal?.throwIfAborted();
    if (!enabled()) throw Error("disabled");
    const result = await port.search(
      {
        query,
        literal: !jointMatch,
        originalsOnly: true,
        limit: 16,
        currentConversationId: ctx.sessionId,
        ...(ctx.timeZone ? { timeZone: ctx.timeZone } : {}),
      },
      signal,
    );
    // A slow optional search can finish after the result was delivered.
    // In that case it must never touch coverage or the snapshot ledger.
    signal?.throwIfAborted();
    if (result.coverage && (!coverage || coverage.status === "scanned")) coverage = result.coverage;
    const rows = originals(result.results.slice(0, 16));
    const hits = jointMatch ? rows.filter(jointMatch) : rows;
    remember(hits);
    return hits;
  };
  const queries = [...new Set([question, ...subjects])];
  const leadQuery = queries.join(" ");
  const literalCount = queries.length;
  const combined =
    request.includeLeads && !request.survey && !request.alreadyRead?.length && limit >= 4
      ? combinedClues(question, subjects)
      : undefined;
  const [groups, together] = await Promise.all([
    Promise.all(queries.map((q) => search(q))),
    combined
      ? optionalHits((stop) => search(combined.query, combined.matches, stop), ctx.abortSignal)
      : [],
  ]);
  ctx.abortSignal?.throwIfAborted();
  // Require actual overlap. A normal search can also return neighbours
  // matching just one clue. Give the joint result a slot after each
  // independent subject and before a transport budget can cut the tail.
  if (combined && together.length) {
    queries.push(combined.query);
    groups.push(together);
  }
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
  type Lead = { from: string; code: string; query: string; score: number; group: number };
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
      // Optional intersections cannot trigger an extra lookup or take
      // either reference follow-up away from a literal search.
      if (index >= literalCount || !local || rank >= 6) return;
      const codes = routingReferences(raw);
      if (codes.size !== 1) return;
      for (const [code, query] of codes) {
        // A one-word lookup can be the entire subject of an indexed title.
        // Keep the two-term threshold for partial subjects and body-only hits.
        const fullSubject =
          queryTerms.size === 1 &&
          title.size === 2 &&
          title.has(code) &&
          overlap(title, queryTerms) === 1;
        if (
          query.length > 48 ||
          queries.includes(query) ||
          (!queryTerms.has(code) && common < 2 && !fullSubject)
        )
          continue;
        const priority = score + (index ? 2 : 0);
        if (priority > (pivots.get(code)?.score ?? 0))
          pivots.set(code, { from: ref.documentId, code, query, score: priority, group: index });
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
  const protectedIds = new Set<string>();
  const follow = await Promise.all(leads.map((lead) => search(lead.query)));
  follow.forEach((group, i) => {
    const lead = leads[i]!;
    const relatedIds = new Set<string>();
    group.forEach((ref, rank) => {
      const title = routingTerms(ref.title ?? "");
      // A near neighbour with a different reference is not corroboration.
      if (
        !title.includes(lead.code) &&
        (title.some(isRoutingReference) || !routingTerms(ref.snippet ?? "").includes(lead.code))
      )
        return;
      if (lead.from !== ref.documentId) relatedIds.add(ref.documentId);
      add(ref, lead.score * 0.82 + 1 / (rank + 1));
    });
    // Protect actual reference matches. A lookup that finds no other
    // original must not turn off protections for the whole question.
    if (relatedIds.size) {
      protectedIds.add(lead.from);
      for (const id of relatedIds) protectedIds.add(id);
    }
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
  const joint: string[][] = [];
  const focused: DocRef[] = [];
  const corrections: DocRef[] = [];
  const linkedSeeds = new Set<string>();
  let bridge: Extract<LinkedOriginal, { edge: "mention" }> | undefined;
  let topic: Extract<LinkedOriginal, { edge: "topic" }> | undefined;
  if (related && enabled() && ((ranked.length && limit > 1) || showHits)) {
    const seeds = ranked.slice(0, MAX_ORIGINAL_SEEDS);
    const weights = new Map(seeds.map((hit) => [hit.ref.documentId, hit.score]));
    const ids = Array.from(weights.keys());
    const direct =
      !request.survey && !request.alreadyRead?.length && limit >= 3 && port.originalSnapshot
        ? {
            candidates: ranked.slice(0, 16).map((hit) => hit.ref.documentId),
            ...(request.includeLeads ? { leadQuery } : {}),
            ...(limit === 6 &&
            ranked.length >= 6 &&
            queries.length === 1 &&
            !showHits &&
            !protectedIds.size &&
            !routingReferences(question).size &&
            port.recallPageCurrent
              ? { topic: true as const }
              : {}),
            ...(queries.length === 1 && limit >= 4 && port.indexedReferencePairs
              ? { compare: true as const }
              : {}),
          }
        : undefined;
    const focus: RecallFocus | undefined =
      request.survey || (request.includeLeads && (!direct || !ranked.length))
        ? { question: leadQuery, at: now }
        : direct
          ? { question, at: now, direct }
          : undefined;
    const suggestions = await optionalHits((stop) => related(ids, focus, stop), ctx.abortSignal);
    ctx.abortSignal?.throwIfAborted();
    const bounded = suggestions.slice(
      0,
      MAX_ORIGINAL_SEEDS * MAX_RELATED + (showHits ? MAX_CLAIM_LEADS : 0),
    );
    remember(originals(bounded.flatMap((p) => (p.edge === "mention" ? [] : [p.ref]))));
    for (const pointer of bounded) {
      const { from, edge, ref } = pointer;
      if (isCognitionAuthoredDocument(ref.sourceId, ref.documentType)) continue;
      if (edge === "topic") {
        if (direct?.topic && bounded.length === 1 && ids[0] === from) topic = pointer;
        continue;
      }
      // Hold the entire proposal outside the ordinary ranking. Never
      // nudge a single record independently of its live witnesses.
      if (edge === "mention") {
        if (
          direct &&
          weights.has(from) &&
          (!pointer.alternative || direct.compare) &&
          (!pointer.via || originals([pointer.via]).length)
        )
          bridge = pointer;
        continue;
      }
      // Do not put page suggestions in the automatic read pool, even
      // with slots to spare. No original has been opened via this route.
      if (edge === "claim") {
        if (showHits && focused.length < MAX_CLAIM_LEADS) focused.push(ref);
        continue;
      }
      const origin = weights.get(from);
      if (!origin) continue;
      if (limit === 1) {
        // Preserve the sole direct winner. Its reply may be the only
        // record with the correction and no words from the question.
        if (edge === "replies-to" || edge === "succeeds") corrections.push(ref);
        continue;
      }
      if (edge !== "co-support") {
        protectedIds.add(ref.documentId);
        linkedSeeds.add(from);
      }
      if (pointer.joint) joint.push(...pointer.joint);
      const weight =
        edge === "replies-to" || edge === "succeeds" ? 0.92 : edge === "co-support" ? 0.6 : 0.55;
      // A structural pointer adds no independent text evidence. Repeated
      // links must not stack a second search-hit bonus.
      const known = seen.get(ref.documentId);
      if (known) known.score = Math.max(known.score, origin * weight);
      else add(ref, origin * weight);
    }
  }
  const pool = related ? [...seen.values()].sort(bestFirst) : ranked;
  // Treat a model-supplied id as a hint. A search result may have been
  // discarded or a real read superseded while these lookups were in flight.
  const prior = request.alreadyRead?.filter(wasDelivered);
  const selected = chooseOriginals(
    groups,
    pool,
    seen,
    limit,
    protectedIds,
    joint,
    queries,
    now,
    queryTerms,
    prior,
  );
  ctx.abortSignal?.throwIfAborted();
  if (topic && selected[0] === topic.from && selected.length === 6) {
    // A second, independently matched fact can displace a weak match
    // only after ordinary selection. Keep structural connections and
    // any strong page matches already found, even in the last slot.
    const { route, snapshot } = topic;
    const missing = firstMissingOriginal(route.strong, selected, seen);
    const from = topic.from;
    const indexed = () =>
      !!missing && !!port.recallPageCurrent?.(from, route.nodeId, route.revision, missing);
    if (
      missing &&
      indexed() &&
      port.originalSnapshot?.(route.sources) === snapshot &&
      completeBridge(
        selected,
        [topic.from, missing],
        limit,
        groups,
        seen,
        new Set([...protectedIds, ...selected.slice(0, 4), ...route.strong]),
        joint,
      )
    ) {
      captured.push({
        ids: route.sources,
        revision: snapshot,
        direct: true,
        indexed,
      });
    }
  }
  if (bridge) {
    const path = [...(bridge.via ? [bridge.via] : []), bridge.ref];
    const chain = [bridge.from, ...path.map((r) => r.documentId)];
    // A narrower reading still depends on the competing subject's
    // wording. Bind both pairs through the end of publication.
    const { alternative, from, ref } = bridge;
    const indexed = alternative
      ? () =>
          !!port.indexedReferencePairs?.(
            [alternative.keys[0], from, ref.documentId],
            [alternative.keys[1], ...alternative.ids],
          )
      : undefined;
    const ids = alternative?.window ?? chain;
    const compare = alternative?.include ? [...chain, ...alternative.ids] : chain;
    if (
      (!alternative || (groups.length === 1 && ids.every((id) => seen.has(id)))) &&
      (!indexed || indexed()) &&
      port.originalSnapshot?.(ids) === bridge.snapshot &&
      completeBridge(
        selected,
        compare,
        limit,
        groups,
        seen,
        alternative ? new Set([...protectedIds, ...linkedSeeds]) : protectedIds,
        joint,
        alternative && !alternative.include ? alternative.ids[1] : undefined,
      )
    ) {
      captured.push({ ids, revision: bridge.snapshot, direct: true, indexed });
      for (const ref of path) if (!seen.has(ref.documentId)) add(ref, 0);
    }
  }
  // A single search does not trade away a read to complete a joint
  // claim. Offer the missing witness as a lead when requested.
  if (showHits)
    for (const group of joint) {
      const missing = group.filter((id) => !selected.includes(id));
      if (group.length > 1 && missing.length === 1) protectedIds.add(missing[0]!);
    }
  focused.unshift(...corrections);
  for (const ref of focused) if (!seen.has(ref.documentId)) add(ref, 0);
  const previews = showHits
    ? enabled()
      ? survey(
          port,
          selected,
          pool,
          seen,
          groups,
          protectedIds,
          prior,
          focused.map((ref) => ref.documentId),
          queryTerms,
          !request.survey,
        )
      : null
    : undefined;
  const snippets = new Map<string, string>();
  for (const id of selected) {
    const text = seen.get(id)?.ref.snippet;
    if (text) snippets.set(id, text.slice(0, 2048));
  }
  return { ids: selected, coverage, snippets, previews, captured };
}

// Neither a backlogged graph nor an optional phrase intersection can
// indefinitely delay or discard the independent literal lookups.
async function optionalHits<T>(
  read: (stop: AbortSignal) => Promise<T[]>,
  signal?: AbortSignal,
): Promise<T[]> {
  if (signal?.aborted) return [];
  const timeout = new AbortController();
  const stop = signal ? AbortSignal.any([signal, timeout.signal]) : timeout.signal;
  const expired = Promise.withResolvers<T[]>();
  const cancel = () => expired.resolve([]);
  stop.addEventListener("abort", cancel, { once: true });
  const timer = setTimeout(() => timeout.abort(), 150);
  try {
    return await Promise.race([read(stop), expired.promise]);
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
    stop.removeEventListener("abort", cancel);
  }
}

/** Only installed for interactive owner turns. The canonical fetch tool
 * records exactly the returned spans for the ordinary citation protocol. */
export function recallTool(
  port: SearchPort,
  fetchMany: ToolHandle,
  enabled: () => boolean,
  related?: RelatedOriginals,
  clock: () => number = Date.now,
  reads?: Pick<CitationReads, "deliveredSourceRevision" | "requireSurveyReads">,
): ToolHandle {
  return {
    name: "knowledge_recall",
    schema: args,
    // Session progress can reach the structured logs before validation.
    summarize: () => "Find original records",
    description:
      "Quick first pass on original documents. Use only when lookup is allowed. Share a useful preliminary finding promptly. Always run an independent search_many for document facts in this turn, even on a hit. If already searched, follow new clues. Use search_many directly for filters. For changing plans or competing matches use limit=8 and includeLeads=true for alternatives. survey=true returns hits only. Open decisive hits and retry omitted reads with fetch_many. Check later replies, corrections and both ends of partial reads. Cite exact quotes from returned passages. No match cannot establish absence.",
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
        const start = performance.now();
        const { ids, coverage, snippets, previews, captured } = await recallDocuments(
          port,
          parsed.data,
          ctx,
          enabled,
          related,
          clock(),
          (id) => {
            const revision = reads?.deliveredSourceRevision(ctx, id);
            return !!revision && port.originalRevision?.(id) === revision;
          },
        );
        ctx.abortSignal?.throwIfAborted();
        if (!enabled() || previews === null) return disabled;
        const scan = coverage ? { coverage } : {};
        // Check every search boundary after the final await. Reserve the whole
        // exposed list before publishing any of the staged document reads.
        const visible =
          parsed.data.survey || !previews ? previews : visibleUnopenedHits(previews, ctx.timeZone);
        const hitIds = visible?.map((hit) => hit.documentId) ?? [];
        // Hidden search alternatives do not hold up a direct read. A
        // body-derived route is sensitive to its observed versions even
        // when the caller requested no previews.
        const checkSearches = parsed.data.survey || hitIds.length > 0;
        const current = () =>
          captured.every(
            ({ ids, revision, direct, indexed }) =>
              (!direct && !checkSearches) ||
              (revision !== null &&
                (!indexed || indexed()) &&
                port.originalSnapshot?.(ids) === revision),
          );
        // A sibling tool can hold the entire response after this invocation
        // settles. Keep the body and delivery callbacks behind the same check.
        const publication = ctx.citationPublication;
        const beforePublish = (valid: () => boolean, commits: Array<() => void> = []) => {
          try {
            if (ctx.abortSignal?.aborted || !enabled() || !valid()) return disabled;
            for (const commit of commits) commit();
          } catch {
            return disabled;
          }
          return undefined;
        };
        if (parsed.data.survey && previews) {
          if (!current() || !reads?.requireSurveyReads(ctx, hitIds)) return disabled;
          if (publication) publication.check = () => beforePublish(current);
          return {
            kind: "search.results",
            results: previews,
            query: parsed.data.question,
            durationMs: performance.now() - start,
            ...scan,
          };
        }
        if (!ids.length && !hitIds.length) return { kind: "document.batch", items: [], ...scan };
        // A child can finish while another is blocked on a read. Do not
        // publish its body or a receipt until the complete batch is allowed.
        const exposed = hitIds.length ? [...ids, ...hitIds] : ids;
        const snapshot = port.originalSnapshot?.(exposed);
        if (snapshot === null || (hitIds.length && snapshot === undefined)) return disabled;
        const commits: Array<() => void> = [];
        // A reserved retry or unopened lead is not a delivered document.
        // Enforce that distinction here even if a host only supplies a budget.
        const opened = new Set<string>();
        const result = !ids.length
          ? { kind: "document.batch" as const, items: [] }
          : await fetchMany.invoke(
              { documents: ids.map((documentId) => ({ documentId, maxContentChars: 2048 })) },
              {
                ...ctx,
                recallSnippets: snippets,
                deliverRecallRead: (commit) => commits.push(commit),
                deliverDocumentRead: (id, commit, index) => {
                  if (!opened.has(id)) return;
                  if (ctx.deliverDocumentRead) ctx.deliverDocumentRead(id, commit, index);
                  else commit();
                },
                onChildStart: undefined,
                onChildResult: undefined,
              },
            );
        ctx.abortSignal?.throwIfAborted();
        if (!enabled()) return disabled;
        if (result.kind !== "document.batch") return result;
        if (!current()) return disabled;
        // One final synchronous snapshot covers both the opened documents
        // and all alternatives, even when the searches completed separately.
        if (snapshot !== undefined && port.originalSnapshot?.(exposed) !== snapshot)
          return disabled;
        // Keep a failed automatic lookup actionable without embedding
        // untracked document ids or exception detail in free-form text.
        const items = result.items.map((item, i) => {
          if (item.kind !== "error") return item;
          const retry = ids[i];
          if (item.code === "fetch_failed" && retry && snapshot !== undefined && reads)
            return {
              ...item,
              retryDocumentId: retry,
              message:
                "Could not automatically read this record. Try fetch_many with retryDocumentId as documentId and a small maxContentChars.",
            };
          return { ...item, message: "Automatic read unavailable." };
        });
        const batch = {
          kind: result.kind,
          items,
          ...scan,
          ...(visible?.length ? { unopened: visible } : {}),
        };
        // Reserve only ids that survive the transport budget. A text cut
        // can expose a prefix, so keep all its guards and grant no reads.
        const budget = ctx.structuredReadDelivery?.maxCharacters;
        const fitted =
          budget === undefined || budget === Infinity
            ? undefined
            : fitToolResultForModel(batch, budget, {
                timeZone: ctx.timeZone,
                toolName: "knowledge_recall",
              });
        const delivered = fitted?.result ?? batch;
        if (delivered.kind !== "document.batch") return disabled;
        if (!fitted?.shrink?.cut)
          for (const item of delivered.items)
            if (item.kind === "document") opened.add(item.ref.documentId);
        const required = delivered.items.flatMap((item) =>
          item.kind === "document"
            ? [item.ref.documentId]
            : item.retryDocumentId
              ? [item.retryDocumentId]
              : [],
        );
        for (const hit of delivered.unopened ?? []) required.push(hit.documentId);
        if ((reads || hitIds.length) && !reads?.requireSurveyReads(ctx, required)) return disabled;
        if (publication) {
          publication.check = () =>
            beforePublish(
              () =>
                // Even an unopened alternative can have decided a
                // direct route. Its version must still match here.
                current() &&
                (snapshot === undefined || port.originalSnapshot?.(exposed) === snapshot),
              commits,
            );
        } else {
          for (const commit of commits) commit();
        }
        return batch;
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
