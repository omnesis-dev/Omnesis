// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { calendarLabels, namesCalendarDate } from "../brain/knowledge/calendar-cues.js";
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
export const words = (value: string) =>
  [
    ...routingTerms(value),
    ...(value.match(/(?<![\p{L}\p{N}])(?:\p{N}{2,4}|\p{L}{3})(?![\p{L}\p{N}])/gu) ?? [])
      .slice(0, 32)
      .map((s) => s.toLowerCase())
      .filter((t) => !shortFiller.has(t)),
  ].map((t) => t.normalize("NFKD").replace(/\p{M}/gu, ""));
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
    const text = [c.ref.title?.slice(0, 192), c.ref.snippet?.slice(0, 640)].join(" ");
    const cues = new Set(words(text));
    for (const t of cues) frequency.set(t, (frequency.get(t) ?? 0) + 1);
    return { c, cues, text, rank, id: c.ref.documentId, elapsed: age(c) };
  });
  const seeds = rows.filter((r) => anchors.has(r.id) && r.elapsed <= 2 * half);
  const others = rows.flatMap(({ c, cues, text, rank, id, elapsed }) => {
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
    const matchesCalendar =
      !labels.size || overlap(labels, new Set(calendarLabels(text))) === labels.size;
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

export function chooseOriginals(
  groups: DocRef[][],
  pool: Candidate[],
  seen: Map<string, Candidate>,
  limit: number,
  preserve: ReadonlySet<string> | undefined,
  joint: string[][],
  queries: readonly string[],
  now: number,
  queryTerms: Set<string>,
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

  const dated = /(?<!\p{N})(?:\p{N}{4}|\p{N}{1,2}[./-]\p{N}{1,2})(?!\p{N})/u;
  const historical =
    /\b(?:as of|before|previous(?:ly)?|earlier|original(?:ly)?|ago|yesterday|last (?:week|month|year))\b/iu;
  const fixedTime = queries.some(
    (q) => historical.test(q) || routingReferences(q).size || dated.test(q),
  );
  // The wider search for a recent connection must preserve any time
  // expressed in words. An isolated month can also be an event name.
  const finish = () => {
    if (
      !fixedTime &&
      preserve &&
      !alreadyRead?.length &&
      selected.length === limit &&
      limit >= 5 &&
      pool.length > limit &&
      !queries.some(
        (q) =>
          namesCalendarDate(q) ||
          /\p{N}{1,2}(?:月|日|월|일)|(?:星期|周|週)[一二三四五六日天]|[月火水木金土日]曜日/u.test(
            q,
          ),
      )
    ) {
      const labels = new Set(queries.flatMap(calendarLabels));
      if (
        labels.size &&
        queries.some((q) =>
          /(?<!\p{L})(?:last|previous|précédente?|derni(?:er|ère)|pasad[oa]|letzt(?:e[nmsr]?)?|scors[oa]|vorige)(?!\p{L})/iu.test(
            q,
          ),
        )
      )
        return selected;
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
