// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { z } from "zod";
import {
  fitToolResultForModel,
  instantSafeEnd,
  visibleUnopenedHits,
  withoutCutInstantAtEnd,
  type CitationReads,
  type SearchPort,
  type SearchPortResult,
  type ToolContext,
  type ToolHandle,
} from "@omnesis/agent";
import { MAX_UNOPENED_HITS, MAX_UNOPENED_CHARACTERS, type DocRef } from "@omnesis/core";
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

export const MAX_SURVEY_HITS = 24;
export const MAX_PREVIEW_BODY_BYTES = 16 * 1024;
const SURVEY_SNIPPET_CHARS = 192;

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
      `With direct reads, include up to ${MAX_UNOPENED_HITS} other search hits as unopened. Fetch a lead before relying on it. Ignored with survey=true.`,
    ),
  survey: z
    .boolean()
    .optional()
    .describe(
      `For a broad overview without direct reads, set true to inspect up to ${MAX_SURVEY_HITS} brief search hits instead of reading documents. Then fetch_many the decisive originals together, including any counterexample. A hit is not a read. limit controls direct reads only.`,
    ),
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

// A sparse reply or translated record can rank high without repeating the
// question. Give each independent search one vote per document. Restrict
// the last read to a top-five result and keep exact reference pairs intact.
function fuseRanks(groups: readonly DocRef[][]) {
  const votes = new Map<string, { weight: number; best: number; count: number }>();
  for (const group of groups) {
    const counted = new Set<string>();
    for (const [index, { documentId }] of group.entries()) {
      if (counted.has(documentId)) continue;
      counted.add(documentId);
      const vote = votes.get(documentId) ?? { best: Infinity, weight: 0, count: 0 };
      vote.count++;
      vote.best = Math.min(vote.best, index + 1);
      vote.weight += 1 / (4 + index);
      votes.set(documentId, vote);
    }
  }
  return votes;
}

function chooseOriginals(
  groups: DocRef[][],
  pool: Candidate[],
  seen: Map<string, Candidate>,
  limit: number,
  preserve: ReadonlySet<string> | undefined,
  joint: string[][],
  queries: readonly string[],
  now: number,
  alreadyRead?: readonly string[],
) {
  const selected: string[] = [];
  const prior = new Set(alreadyRead);
  const bodies = new Set<string>();
  function signature(ref: DocRef) {
    const passage = ref.snippet?.trim().replace(/\s+/g, " ").slice(0, 300);
    return passage && passage.length >= 48
      ? [ref.sourceId, ref.title, passage, ref.ts].join("\n")
      : "";
  }
  function available({ ref }: Candidate) {
    return !prior.has(ref.documentId) && !bodies.has(signature(ref));
  }
  function take(candidate: Candidate, slot = selected.length) {
    if (slot >= limit || !available(candidate)) return false;
    const { ref } = candidate;
    const key = signature(ref);
    if (key) bodies.add(key);
    prior.add(ref.documentId);
    selected[slot] = ref.documentId;
    return true;
  }
  // Follow-ups should pay only for unseen, strongly ranked documents
  // and explicit dependencies. Never fill the budget with a weak tail.
  if (alreadyRead?.length && preserve) {
    const candidates = fuseRanks(groups);
    const preferred = new Set(
      groups.slice(1).map((g) => g.find((x) => !prior.has(x.documentId))?.documentId),
    );
    const cap = Math.max(4, limit);
    for (const hit of pool) {
      const id = hit.ref.documentId;
      if (preserve.has(id) || (preferred.has(id) && candidates.get(id)!.best <= cap)) take(hit);
    }
    for (const [id, vote] of [...candidates].sort((a, b) => b[1].weight - a[1].weight))
      if (vote.best <= cap || (vote.count > 1 && vote.best <= 8)) take(seen.get(id)!);
    // If the first few hits were all seen, still surface a new result.
    if (!selected.length) pool.some((hit) => take(hit));
    return selected;
  }
  for (const group of groups.slice(1)) {
    // Reserve a witness for each side of a comparison.
    for (const ref of group) if (take(seen.get(ref.documentId)!)) break;
  }
  const votes = groups.length > 1 && limit >= 3 ? fuseRanks(groups) : undefined;
  for (const row of pool) {
    if (selected.length >= limit) break;
    if (votes && selected.length === limit - 1) {
      if (!available(row)) continue;
      const sameReference =
        row.codes.size === 1 && selected.some((id) => overlap(seen.get(id)!.codes, row.codes) > 0);
      if (
        !sameReference &&
        [...votes]
          .filter(([, vote]) => vote.best <= 5)
          .sort((a, b) => b[1].weight - a[1].weight)
          .some(([id]) => take(seen.get(id)!))
      )
        break;
    }
    take(row);
  }
  if (votes && preserve && selected.length === limit && limit >= 5) {
    // Multiple keyword searches can crowd out the strongest results for
    // the whole question. Protect every subject, structural lead and the
    // strongest half. Trade only the least corroborated tail, once per missing result.
    const first = groups[0]!.slice(0, 2).map((x) => x.documentId);
    const locked = new Set([
      ...selected.slice(0, Math.ceil(limit / 2)),
      ...groups.flatMap((g) => g.slice(0, 1).map((x) => x.documentId)),
      ...preserve,
      ...first,
    ]);
    function protectGroups() {
      for (const group of joint) {
        if (group.every((id) => selected.includes(id))) {
          for (const id of group) locked.add(id);
        }
      }
    }
    protectGroups();
    const weight = (id: string) => votes.get(id)?.weight ?? 0;
    const free = selected
      .filter((id) => !locked.has(id))
      .reverse()
      .sort((a, b) => weight(a) - weight(b));
    for (const id of first) {
      const candidate = seen.get(id)!;
      if (!available(candidate)) continue;
      const drop = free.find((key) => !locked.has(key) && selected.includes(key));
      if (!drop) break;
      take(candidate, selected.indexOf(drop));
      protectGroups();
    }
    // One remaining read can complete a jointly supported fact, such as
    // a short approval and the request that sets its scope. Only trade a
    // weak tail match. Preserve complete groups and never follow a partial
    // edge or an alternative witness as a required premise.
    const present = new Set(selected);
    const pairs = joint.flatMap((group) => {
      const missing = group.filter((id) => !present.has(id));
      if (missing.length !== 1 || !group.some((id) => present.has(id) && locked.has(id))) return [];
      const target = seen.get(missing[0]!);
      if (!target || !available(target)) return [];
      const replace = free.find((id) => present.has(id) && !locked.has(id) && !group.includes(id));
      if (!replace) return [];
      return [{ target, replace }];
    });
    const pair = pairs.sort((a, b) => b.target.score - a.target.score)[0];
    if (pair) {
      take(pair.target, selected.indexOf(pair.replace));
      protectGroups();
    }

    // A later source may carry a change. Use time only to break near ties
    // in the last two reads, never to decide which statement is true.
    const dated = /(?<!\p{N})(?:\p{N}{4}|\p{N}{1,2}[./-]\p{N}{1,2})(?!\p{N})/u;
    const historical =
      /\b(?:as of|before|previous(?:ly)?|earlier|original(?:ly)?|ago|yesterday|last (?:week|month|year))\b/iu;
    if (
      groups.length < 3 ||
      queries.some((q) => dated.test(q) || historical.test(q) || routingReferences(q).size)
    )
      return selected;
    const stamp = (id: string) => {
      const ts = seen.get(id)?.ref.ts;
      return ts && Number.isSafeInteger(ts) && ts > 0 && ts <= now ? ts : NaN;
    };
    const tail = free.filter(
      (id) =>
        selected.indexOf(id) >= limit - 2 &&
        votes.has(id) &&
        !seen.get(id)!.codes.size &&
        !groups.every((g) => g.slice(0, 5).some((ref) => ref.documentId === id)),
    );
    if (!tail.length) return selected;
    for (const [id, vote] of [...votes].sort((a, b) => b[1].weight - a[1].weight)) {
      const candidate = seen.get(id)!;
      if (vote.best > 8 || candidate.codes.size || !available(candidate)) continue;
      const replace = tail.find(
        (old) =>
          !locked.has(old) &&
          selected.includes(old) &&
          vote.weight >= weight(old) * 0.8 &&
          stamp(id) - stamp(old) >= 30 * 86_400_000,
      );
      if (replace && take(candidate, selected.indexOf(replace))) protectGroups();
    }
  }
  return selected;
}

function excerpt(text: string | undefined, size: number) {
  if (!text || text.length <= size) return text;
  const end = instantSafeEnd(text, 0, size);
  return withoutCutInstantAtEnd(text.slice(0, end).replace(/[\uD800-\uDBFF]$/u, ""));
}

/** One literal window into the current original. A cached search hint
 * supplies an offset only. Prefer distinct question terms over repetitions
 * of one name. Quantities help distinguish conditions from greetings. */
export function surveyPassage(
  body: string | null,
  hint?: string,
  includeOpening = false,
  terms?: ReadonlySet<string>,
) {
  if (!body || (!hint && !includeOpening)) return undefined;
  const width = SURVEY_SNIPPET_CHARS;
  const start = hint ? Math.max(0, body.indexOf(hint.slice(0, width))) : 0;
  if (!terms?.size || body.length <= width) return excerpt(body.slice(start), width);

  // Bound the work even for compact tables and punctuation-heavy exports.
  // The last region catches replies that repeat a long earlier message.
  const starts = new Set([start, 0]);
  const collect = (offset: number, limit: number) => {
    const slice = body.slice(offset, offset + 2048);
    let previous = -64;
    for (const m of slice.matchAll(/(?:\n|[.!?。！？]\s)\s*/gu)) {
      const next = m.index + m[0].length;
      if (next - previous < 36 || offset + next >= body.length) continue;
      starts.add(offset + next);
      previous = next;
      if (starts.size >= limit) break;
    }
  };
  collect(0, 17);
  if (body.length > 2048) collect(Math.max(0, body.length - 2048), 24);
  let best = -1,
    winner = start;
  for (const at of starts) {
    const text = body
      .slice(at, at + width)
      .normalize("NFKD")
      .replace(/\p{M}/gu, "")
      .toLowerCase();
    const present = new Set(text.match(/[\p{L}\p{N}]+/gu));
    let score = 0;
    for (const term of present) if (terms.has(term)) score += 4;
    if (/\p{N}/u.test(text)) score++;
    if (/\p{Sc}\s*\p{N}|\p{N}\s*[%\p{Sc}]/u.test(text)) score++;
    if (score > best) {
      best = score;
      winner = at;
    }
  }
  return excerpt(body.slice(winner), width);
}

// A shared name from an early result can recover a translated correction
// with few of the question's words. Only reorder optional survey hits.
// Count each window once, ignore ubiquitous terms and keep the bonus
// below the weight of one top-eight hit. No new searches or reads.
function surveyRanks(
  groups: DocRef[][],
  seen: Map<string, Candidate>,
  leading: ReadonlySet<string>,
  question?: ReadonlySet<string>,
) {
  const votes = fuseRanks(groups);
  if (votes.size <= MAX_SURVEY_HITS) return votes;
  const tokens = new Map<string, Set<string>>();
  const frequency = new Map<string, number>();
  const near = new Map<string, number>();
  for (const id of votes.keys()) {
    const { title, snippet } = seen.get(id)!.ref;
    const cues = new Set(words([title?.slice(0, 128), snippet?.slice(0, 360)].join(" ")));
    tokens.set(id, cues);
    for (const term of cues) {
      frequency.set(term, (frequency.get(term) ?? 0) + 1);
      if (leading.has(id)) near.set(term, (near.get(term) ?? 0) + 1);
    }
  }
  for (const [id, vote] of votes) {
    let matches = 0;
    for (const word of tokens.get(id)!) {
      if (question?.has(word)) continue;
      const count = frequency.get(word)!;
      if (count >= 2 && count <= 8) matches += (near.get(word) ?? 0) / count;
    }
    vote.weight += Math.min(0.09, matches * 0.04);
  }
  return votes;
}

/** Give the model a choice when it can recognize a condition or an
 * identity that keyword overlap misses. Keep the direct picks first, then
 * the best of each ranking. The model must open the originals separately. */
function survey(
  port: SearchPort,
  initial: string[],
  pool: Candidate[],
  seen: Map<string, Candidate>,
  groups: DocRef[][],
  skip: string[] = [],
  focused: string[] = [],
  terms?: ReadonlySet<string>,
  alternativesOnly = false,
) {
  const proposed = new Set([...initial, ...focused]);
  const votes = surveyRanks(groups, seen, proposed, terms);
  for (const [id] of [...votes].sort((a, b) => b[1].weight - a[1].weight)) proposed.add(id);
  for (const hit of pool) proposed.add(hit.ref.documentId);
  const shortlist = [...proposed]
    .filter((id) => !skip.includes(id) && !(alternativesOnly && initial.includes(id)))
    .slice(0, alternativesOnly ? MAX_UNOPENED_HITS : MAX_SURVEY_HITS)
    .map((id) => seen.get(id)!.ref);
  if (!shortlist.length) return [];
  // The index and graph reader can lag an edit even before we capture
  // the first revision. Rebuild the exposed fields from one live snapshot.
  const rows = port.originalPreviews?.(shortlist, new Set(focused), terms);
  if (
    !rows ||
    rows.length !== shortlist.length ||
    rows.some(
      (row, i) =>
        row.documentId !== shortlist[i]!.documentId ||
        isCognitionAuthoredDocument(row.sourceId, row.documentType),
    )
  )
    return null;
  // An old link can name a former source. Trust a correction only when
  // the live binding and revision agree, never just a different source id.
  const changed = rows.filter((row, i) => row.sourceId !== shortlist[i]!.sourceId);
  if (
    changed.length &&
    !port.originalsCurrent?.(
      changed.map(({ documentId, sourceId }) => ({
        documentId,
        sourceId,
        revision: port.originalRevision?.(documentId) ?? undefined,
      })),
    )
  )
    return null;
  const previews: DocRef[] = [];
  let remaining = (alternativesOnly ? MAX_UNOPENED_CHARACTERS : 12_000) - 1;
  for (const { documentId, sourceId, sourceType, documentType, ts, title, snippet } of rows) {
    const hit = {
      documentId,
      sourceId,
      sourceType,
      documentType,
      ts,
      title: excerpt(title, 96),
      snippet: excerpt(snippet, SURVEY_SNIPPET_CHARS),
    };
    const cost = JSON.stringify(hit).length + 1;
    if (cost > remaining) continue;
    remaining -= cost;
    previews.push(hit);
  }
  return previews;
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
  const captured: Array<{ ids: string[]; revision: string | null }> = [];
  function remember(hits: DocRef[]) {
    if (!showHits || !port.originalSnapshot || !hits.length) return;
    const ids = [...new Set(hits.map((r) => r.documentId))];
    captured.push({ ids, revision: port.originalSnapshot(ids) });
  }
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
    const hits = originals(result.results.slice(0, 16));
    remember(hits);
    return hits;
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
  const protectedIds = new Set<string>();
  const joint: string[][] = [];
  const focused: string[] = [];
  if (related && enabled() && (ranked.length || request.survey) && limit > 1) {
    const seeds = ranked.slice(0, MAX_ORIGINAL_SEEDS);
    const weights = new Map(seeds.map((hit) => [hit.ref.documentId, hit.score]));
    const ids = Array.from(weights.keys());
    const suggestions = await linked(
      related,
      ids,
      request.survey ? { question: queries.join(" "), at: now } : undefined,
      ctx.abortSignal,
    );
    ctx.abortSignal?.throwIfAborted();
    const bounded = suggestions.slice(
      0,
      MAX_ORIGINAL_SEEDS * MAX_RELATED + (request.survey ? MAX_CLAIM_LEADS : 0),
    );
    remember(originals(bounded.map((p) => p.ref)));
    for (const pointer of bounded) {
      const { from, edge, ref } = pointer;
      if (isCognitionAuthoredDocument(ref.sourceId, ref.documentType)) continue;
      // A page match never changes the automatic reads. Surface only
      // original pointers among the optional choices for a survey.
      if (edge === "claim") {
        if (request.survey && focused.length < MAX_CLAIM_LEADS) {
          focused.push(ref.documentId);
          if (!seen.has(ref.documentId)) add(ref, 0);
        }
        continue;
      }
      const origin = weights.get(from);
      if (!origin) continue;
      if (edge !== "co-support") protectedIds.add(ref.documentId);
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
    leads.length ? undefined : protectedIds,
    joint,
    queries,
    now,
    prior,
  );
  ctx.abortSignal?.throwIfAborted();
  const previews = showHits
    ? enabled()
      ? survey(port, selected, pool, seen, groups, prior, focused, queryTerms, !request.survey)
      : null
    : undefined;
  const snippets = new Map<string, string>();
  for (const id of selected) {
    const text = seen.get(id)?.ref.snippet;
    if (text) snippets.set(id, text.slice(0, 1400));
  }
  return { ids: selected, coverage, snippets, previews, captured };
}

// A missing or backlogged graph cannot hold up the original result.
async function linked(
  related: RelatedOriginals,
  ids: string[],
  focus: RecallFocus | undefined,
  signal?: AbortSignal,
): Promise<LinkedOriginal[]> {
  if (signal?.aborted) return [];
  const timeout = new AbortController();
  const stop = signal ? AbortSignal.any([signal, timeout.signal]) : timeout.signal;
  const expired = Promise.withResolvers<LinkedOriginal[]>();
  const cancel = () => expired.resolve([]);
  stop.addEventListener("abort", cancel, { once: true });
  const timer = setTimeout(() => timeout.abort(), 150);
  try {
    return await Promise.race([related(ids, focus, stop), expired.promise]);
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
      "Find and read original documents in one step for a focused factual question, change of plan or comparison. Returns a document.batch. For changing plans or competing matches choose limit=8 and includeLeads=true. This adds unopened alternatives alongside the reads. For broad exploration survey=true returns search.results only. Open a hit with fetch_many before using it. Neither mode guarantees completeness. Long reads may start near a search hit. Cite partial reads with an exact quote from the returned passage. Check both omitted ends, identity, reversals and conflicting dates before answering. Use search_many for filters, follow-up or gaps.",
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
        const current = () =>
          captured.every(
            ({ ids, revision }) => revision !== null && port.originalSnapshot?.(ids) === revision,
          );
        if (parsed.data.survey && previews) {
          if (!current() || !reads?.requireSurveyReads(ctx, hitIds)) return disabled;
          return {
            kind: "search.results",
            results: previews,
            query: parsed.data.question,
            durationMs: performance.now() - start,
            ...scan,
          };
        }
        if (!ids.length) return { kind: "document.batch", items: [], ...scan };
        // A child can finish while another is blocked on a read. Do not
        // publish its body or a receipt until the complete batch is allowed.
        const exposed = hitIds.length ? [...ids, ...hitIds] : ids;
        const snapshot = port.originalSnapshot?.(exposed);
        if (snapshot === null || (hitIds.length && snapshot === undefined)) return disabled;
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
        if (hitIds.length && !current()) return disabled;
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
        const delivered =
          budget === undefined
            ? batch
            : fitToolResultForModel(batch, budget, {
                timeZone: ctx.timeZone,
                toolName: "knowledge_recall",
              }).result;
        if (delivered.kind !== "document.batch") return disabled;
        const required = delivered.items.flatMap((item) =>
          item.kind === "document"
            ? [item.ref.documentId]
            : item.retryDocumentId
              ? [item.retryDocumentId]
              : [],
        );
        for (const hit of delivered.unopened ?? []) required.push(hit.documentId);
        if ((reads || hitIds.length) && !reads?.requireSurveyReads(ctx, required)) return disabled;
        for (const commit of commits) commit();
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
