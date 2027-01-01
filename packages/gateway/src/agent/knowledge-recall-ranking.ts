// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import {
  calendarLabels,
  namesCalendarDate,
  monthTerm,
  weekday,
} from "../brain/knowledge/calendar-cues.js";
import { routingTerms, routingReferences } from "../brain/knowledge/cue-index.js";
import type { DocRef } from "@omnesis/core";

export type Candidate = {
  ref: DocRef;
  score: number;
  passage: number;
  codes: Set<string>;
  name: string;
};

const shortFiller = new Set(
  "the and our for you but can has her him she not had was who its how out now did are any ask got all why his get use way new one two".split(
    " ",
  ),
);
export const matchTerm = (t: string) => monthTerm(t).normalize("NFKD").replace(/\p{M}/gu, "");
export const words = (value: string) =>
  [
    ...routingTerms(value),
    ...(value.match(/(?<![\p{L}\p{N}])(?:\p{N}{2,4}|\p{L}{3})(?![\p{L}\p{N}])/gu) ?? [])
      .slice(0, 32)
      .map((s) => s.toLowerCase())
      .filter((t) => !shortFiller.has(t)),
  ].map(matchTerm);
export const overlap = (a: Set<string>, b: Set<string>) => [...a].filter((t) => b.has(t)).length;

// A sparse reply or translated record can rank high without repeating the
// question. Give each independent search one vote per document. Restrict
// the last read to a top-five result and keep exact reference pairs intact.
export function fuseRanks(groups: readonly DocRef[][]) {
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

function evidenceText({ title, snippet }: DocRef) {
  return [title?.slice(0, 192), snippet?.slice(0, 640)].join(" ");
}

// Separate lookups for a name and a short qualifier can each fill an
// entire page with one-sided matches. Try their intersection too. Only
// quote plain words actually in the question. Never parse an arbitrary
// model string as a filter or turn a reference number into a phrase.
export function combinedClues(question: string, subjects: readonly string[]) {
  if (subjects.length !== 2 || routingReferences(question).size) return;
  const parts = subjects.map((s) => s.trim().replace(/\s+/gu, " "));
  if (parts.some((s) => !/^[\p{L}\p{M}\p{N}]+(?: [\p{L}\p{M}\p{N}]+){0,5}$/u.test(s))) return;
  const phrase = parts.find((s) => s.includes(" "));
  const qualifier = parts.find((s) => !s.includes(" "));
  if (!phrase || !qualifier) return;
  const tokens = (s: string) =>
    s
      .normalize("NFC")
      .toLowerCase()
      .match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];
  const request = " " + tokens(question).join(" ") + " ";
  if (parts.some((part) => !request.includes(" " + tokens(part).join(" ") + " "))) return;
  const terms = new Set(words(phrase));
  const extra = words(qualifier);
  if (terms.size < 2 || !extra.length || overlap(new Set(extra), terms)) return;
  for (const term of extra) terms.add(term);
  return {
    query: `"${phrase}" "${qualifier}"`,
    matches: (hit: DocRef) => overlap(terms, new Set(words(evidenceText(hit)))) === terms.size,
  };
}

function coversCalendar(labels: Set<string>, calendar: Set<string>) {
  return !labels.size || overlap(labels, calendar) === labels.size;
}

// A near tie has several independent search votes. An undated reply
// can still report what happened at the event. Reject a contradictory
// weekday or month in the incoming evidence, not an omitted label.
function calendarConflict(labels: Set<string>, ref: DocRef) {
  if (!labels.size) return false;
  const incoming = calendarLabels(evidenceText(ref));
  if (!incoming.length) return false;
  for (const days of [false, true]) {
    const keys = (values: Iterable<string>) =>
      new Set(
        [...values].flatMap((t) => {
          const day = weekday(t);
          return (day !== undefined) === days ? [day ?? t] : [];
        }),
      );
    const asked = keys(labels);
    const shown = keys(incoming);
    if (asked.size && shown.size && !overlap(asked, shown)) return true;
  }
  return false;
}

// One recent reply may carry a query term and a clue from a leading
// result. Consider a single swap. Only a later read can confer authority.
function recentConnection(
  pool: Candidate[],
  selected: string[],
  held: ReadonlySet<string>,
  groups: DocRef[][],
  terms: Set<string>,
  labels: Set<string>,
  now: number,
  available: (c: Candidate) => boolean,
) {
  // Time contributes at most one result page of rank credit, half after
  // two weeks. The first three selected documents cannot be exchanged.
  const half = 14 * 86_400_000;
  const anchors = new Set(selected.slice(0, 3));
  const locked = new Set([
    ...anchors,
    ...held,
    ...groups.flatMap((g, i) => g.slice(0, i ? 1 : 2).map((r) => r.documentId)),
  ]);
  function age(r: Candidate) {
    const t = r.ref.ts;
    return t && Number.isSafeInteger(t) && t > 0 && t <= now ? now - t : Infinity;
  }
  const shortlist = pool.slice(0, 16);
  if (!shortlist.some((r) => anchors.has(r.ref.documentId) && age(r) <= half * 2)) return;
  const frequency = new Map<string, number>();
  const rows = shortlist.map((c, rank) => {
    const text = evidenceText(c.ref);
    const cues = new Set(words(text));
    const calendar = calendarLabels(text);
    // One hyphenated weekday can tokenize as two independent words.
    // Match calendar labels whole but withhold their parts as extra clues.
    for (const label of calendar) {
      for (const part of label.split("-")) {
        const key = matchTerm(part);
        if (!terms.has(key)) cues.delete(key);
      }
    }
    for (const t of cues) frequency.set(t, (frequency.get(t) ?? 0) + 1);
    return {
      c,
      cues,
      calendar: new Set(calendar),
      rank,
      id: c.ref.documentId,
      elapsed: age(c),
    };
  });
  const seeds = rows.filter((r) => anchors.has(r.id) && r.elapsed <= 2 * half);
  const others = rows.flatMap(({ c, cues, calendar, rank, id, elapsed }) => {
    if (locked.has(id) || c.codes.size || !Number.isFinite(elapsed)) return [];
    let linked = 0;
    const question = new Set([...cues].filter((t) => terms.has(t)));
    for (const seed of seeds) {
      if (!overlap(seed.cues, question)) continue;
      let count = 0;
      for (const t of cues)
        if (
          t.length >= 4 &&
          /\p{L}/u.test(t) &&
          !terms.has(t) &&
          seed.cues.has(t) &&
          frequency.get(t)! <= Math.max(3, rows.length / 3)
        )
          count++;
      linked = Math.max(linked, count);
    }
    // Use the strongest single connection, never combine unrelated
    // subjects to produce one match. Common footer text earns no credit.
    // Each distinct clue can move a hit two places, up to six clues.
    const merit = 16 / (1 + elapsed / half) + 2 * Math.min(6, linked) - rank;
    const matchesCalendar = coversCalendar(labels, calendar);
    return [{ c, id, linked, elapsed, merit, matchesCalendar }];
  });
  const old = others.filter((r) => selected.includes(r.id)).sort((a, b) => a.merit - b.merit)[0];
  if (!old) return;
  const next = others
    .filter(
      (r) =>
        r.matchesCalendar &&
        available(r.c) &&
        r.linked >= 2 &&
        r.linked > old.linked &&
        r.elapsed < old.elapsed &&
        r.c.score >= old.c.score / 2 &&
        r.merit >= old.merit + 2,
    )
    .sort((a, b) => b.merit - a.merit)[0];
  if (!next) return;
  // A lead corroborated by multiple searches keeps its place unless
  // the replacement did better in at least one of those same searches.
  const supporting = groups.filter((g) => g.some((r) => r.documentId === old.id));
  if (
    supporting.length > 1 &&
    !supporting.some((g) => {
      const index = g.findIndex((r) => r.documentId === next.id);
      return index >= 0 && index < g.findIndex((r) => r.documentId === old.id);
    })
  )
    return;
  return { candidate: next.c, slot: selected.indexOf(old.id) };
}

function signature(ref: DocRef) {
  const passage = ref.snippet?.trim().replace(/\s+/g, " ").slice(0, 300);
  return passage && passage.length >= 48
    ? [ref.sourceId, ref.title, passage, ref.ts].join("\n")
    : "";
}

/** Do not use a page to restore a copy that the ordinary ranking left out.
 * No snippet is available for a source found only through the page. */
export function firstMissingOriginal(
  strong: readonly string[],
  selected: readonly string[],
  seen: ReadonlyMap<string, Candidate>,
) {
  const key = (id: string) => {
    const candidate = seen.get(id);
    return candidate && signature(candidate.ref);
  };
  const present = new Set(selected.map(key).filter(Boolean));
  return strong.find((id) => !selected.includes(id) && !present.has(key(id)));
}

export function chooseOriginals(
  groups: DocRef[][],
  pool: Candidate[],
  seen: Map<string, Candidate>,
  limit: number,
  preserve: ReadonlySet<string>,
  joint: string[][],
  queries: readonly string[],
  now: number,
  queryTerms: Set<string>,
  alreadyRead?: readonly string[],
) {
  const selected: string[] = [];
  const prior = new Set(alreadyRead);
  const bodies = new Set<string>();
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
  if (alreadyRead?.length) {
    const candidates = fuseRanks(groups);
    const preferred = new Set(
      groups.slice(1).map((g) => g.find((x) => !prior.has(x.documentId))?.documentId),
    );
    const cap = Math.max(4, limit);
    // A reference from an earlier read can reveal a full page of
    // related entries. Retain the top unseen whole-question hit too.
    if (preserve.size) {
      const first = groups[0]?.slice(0, cap).find((ref) => !prior.has(ref.documentId));
      if (first) take(seen.get(first.documentId)!);
    }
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

  const dated = /(?<!\p{N})(?:\p{N}{4}|\p{N}{1,2}[./-]\p{N}{1,2})(?!\p{N})/u;
  const historical =
    /\b(?:as of|before|previous(?:ly)?|earlier|original(?:ly)?|ago|yesterday|last (?:week|month|year))\b/iu;
  // An exact day or an explicitly historical question must block both
  // time-based swaps. A month by itself can simply label an event.
  const relative =
    /(?<!\p{L})(?:last|previous|précédente?|derni(?:er|ère)|pasad[oa]|letzt(?:e[nmsr]?)?|scors[oa]|vorige)(?!\p{L})/iu;
  const specificDay =
    /\p{N}{1,2}(?:月|日|월|일)|(?:星期|周|週)[一二三四五六日天]|[月火水木金土日]曜日/u;
  const timeEligible = limit >= 5 && selected.length === limit && pool.length > limit;
  const labels = new Set(timeEligible ? queries.flatMap(calendarLabels) : []);
  const fixedTime =
    !timeEligible ||
    // A reference on an unopened graph neighbor cannot date the question.
    selected.some((id) => preserve.has(id) && seen.get(id)?.codes.size) ||
    queries.some(
      (q) =>
        historical.test(q) ||
        routingReferences(q).size ||
        dated.test(q) ||
        namesCalendarDate(q) ||
        specificDay.test(q) ||
        (labels.size && relative.test(q)),
    );
  const finish = () => {
    if (!fixedTime && !alreadyRead?.length) {
      const held = joint.length ? new Set([...preserve, ...joint.flat()]) : preserve;
      const offer = recentConnection(
        pool,
        selected,
        held,
        groups,
        queryTerms,
        labels,
        now,
        available,
      );
      if (offer) take(offer.candidate, offer.slot);
    }
    return selected;
  };
  if (votes && selected.length === limit && limit >= 5) {
    // Multiple keyword searches can crowd out the strongest results for
    // the whole question. Protect every subject, structural lead and the
    // strongest half. Trade only the least corroborated tail, once per missing result.
    const first = groups[0]!.slice(0, 2).map((x) => x.documentId);
    const locked = new Set([
      ...selected.slice(0, Math.ceil(limit / 2)),
      ...groups.flatMap((g) => g.slice(0, 1).map((x) => x.documentId)),
      ...preserve,
      ...selected.filter((id) => overlap(seen.get(id)!.codes, queryTerms) > 0),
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
    if (groups.length < 3 || fixedTime) return finish();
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
    if (!tail.length) return finish();
    for (const [id, vote] of [...votes].sort((a, b) => b[1].weight - a[1].weight)) {
      const candidate = seen.get(id)!;
      if (vote.best > 8 || candidate.codes.size || !available(candidate)) continue;
      if (calendarConflict(labels, candidate.ref)) continue;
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
  return finish();
}

/** Reserve the entire chain or leave the original set alone. Keep the
 * strongest read, explicit references, structural links, each independent
 * subject's first result and every witness of a joint claim. */
export function completeBridge(
  selected: string[],
  chain: string[],
  limit: number,
  groups: DocRef[][],
  seen: Map<string, Candidate>,
  protectedIds: ReadonlySet<string>,
  joint: string[][],
  competing?: string,
) {
  if (!selected.includes(chain[0]!) || new Set(chain).size !== chain.length) return false;
  const missing = chain.filter((id) => !selected.includes(id));
  if (!missing.length && !competing) return false;
  const held = new Set([
    ...chain,
    ...selected.slice(0, Math.max(1, groups.length - 1)),
    ...groups.flatMap((g) => g.slice(0, 1).map((r) => r.documentId)),
    ...protectedIds,
    ...joint.flat(),
  ]);
  const n = Math.max(0, selected.length + missing.length - limit);
  const free = selected.filter((id) => !held.has(id) && !seen.get(id)?.codes.size).reverse();
  // When the question distinguishes one of two records, its
  // counterpart is enough. Keep the other answer as an unopened lead.
  const drop =
    competing && free.includes(competing)
      ? [competing, ...free.filter((id) => id !== competing).slice(0, Math.max(0, n - 1))]
      : free.slice(0, n);
  if (drop.length < n || (!missing.length && !drop.length)) return false;
  const keep = selected.filter((id) => !drop.includes(id));
  selected.splice(0, selected.length, ...keep, ...missing);
  return true;
}
