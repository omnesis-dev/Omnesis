// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import {
  calendarLabels,
  calendarWords,
  monthTerm,
  normalizeClockLabels,
  relativeDay as relative,
  todayWord,
} from "./calendar-cues.js";
import { isRoutingReference, routingTerms } from "./cue-index.js";
import type { OrientationCandidate, HighlightCandidate } from "./orientation-types.js";

type Row = {
  entry: OrientationCandidate;
  surface: Set<string>;
  line: string[];
  matched: number;
  identifiers: number;
  today: boolean;
};

// Group possessive and plural spellings only for ranking. IDs,
// evidence identity and the displayed content stay exact.
export function rankingWord(t: string) {
  return !isRoutingReference(t) && t.length > 4 && t.endsWith("s") && !t.endsWith("ss")
    ? t.replace(/['’]?s$/u, "")
    : t;
}

export function words(text: string) {
  return new Set(routingTerms(text).map(rankingWord));
}

export function common(a: Set<string>, b: Set<string>): number {
  let total = 0;
  for (const token of a) if (b.has(token)) total++;
  return total;
}

// A short room or group code can contradict a match without being
// distinctive enough to establish a match by itself.
const isCode = (t: string) =>
  isRoutingReference(t) ||
  (/^(?:\p{L}{1,3}\p{Nd}{1,3}|\p{Nd}{1,3}\p{L}{1,3})$/u.test(t) &&
    !/^\p{Nd}+(?:am|pm|ms|min|sec|hr|hrs|mm|cm|km|mg|kg|ml|oz|lb|lbs|ft|mph|kph|st|nd|rd|th)$/u.test(
      t,
    ));
const codes = (terms: Set<string>) => new Set([...terms].filter(isCode));

// A shared ticket can accompany two different room numbers. Neither
// side may silently substitute one of the remaining codes for another.
const disagree = (a: Set<string>, b: Set<string>) => common(a, b) < Math.min(a.size, b.size);

function source(row: Row) {
  const refs = row.entry.refs.filter((ref) => ref.startsWith("source:"));
  return refs.length === 1 ? refs[0] : undefined;
}

/** Count connections suggested by the sources themselves. Ignore bare
 * numbers and question terms shared by all the possible alternatives. */
function links(a: Row, b: Row, query: Set<string>) {
  let count = 0;
  for (const k of a.surface)
    if (!weak.has(k) && !query.has(k) && b.surface.has(k) && /\p{L}/u.test(k)) count++;
  return count;
}

// Short words can help distinguish a repeated name or phrase even when
// they carry too little information to qualify for ranking on their own.
function sharesPhrase(a: string, b: string, length: 2 | 3, accepts: (word: string) => boolean) {
  const tokens = (s: string) =>
    s
      .normalize("NFKC")
      .toLowerCase()
      .match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];
  const left = tokens(a);
  const right = " " + tokens(b).join(" ") + " ";
  for (let i = 0; i + length <= left.length; i++) {
    const part = left.slice(i, i + length);
    if (
      part.every((t) => t.length >= (length === 3 ? 3 : 4)) &&
      part.some(accepts) &&
      right.includes(" " + part.join(" ") + " ")
    )
      return true;
  }
  return false;
}

// Three-letter ordinary terms have no ranking weight. An exact
// two-part name can still distinguish "Ari Nolan" from "Tim Nolan".
// The longer token must already have supplied an independent match.
function names(text: string) {
  const pairs = new Set<string>();
  for (const m of text
    .normalize("NFKC")
    .matchAll(/(?<![\p{L}\p{M}])(?=(\p{Lu}\p{Ll}{2,}) (\p{Lu}\p{Ll}{2,})(?![\p{L}\p{M}]))/gu)) {
    const a = m[1]!.toLowerCase(),
      b = m[2]!.toLowerCase();
    if (a === "the" || a === "our" || a === "les" || a === "des" || a === "las" || a === "los")
      continue;
    if (Math.max(a.length, b.length) >= 4) pairs.add(a + " " + b);
  }
  return pairs;
}

// A shared surname and room do not identify the same person. Compare
// unmatched pairs even when a part was in the question itself.
function namesDisagree(a: Set<string>, b: Set<string>) {
  if (!a.size || !b.size) return false;
  const unmatched = new Set(
    [...a].filter((name) => !b.has(name)).flatMap((name) => name.split(" ")),
  );
  return (
    unmatched.size > 0 &&
    [...b].some((name) => !a.has(name) && name.split(" ").some((t) => unmatched.has(t)))
  );
}

// Veto conflicting session labels. A label is never positive evidence.
// Ambiguous relative dates already have a separate check below.
const periods = [
  /(?<!\p{L})(?:morning|matin|matinée|vormittag|mattina|manhã|ochtend)(?!\p{L})/iu,
  /(?<!\p{L})(?:afternoon|après[- ]midi|nachmittag|pomeriggio|tarde|middag)(?!\p{L})/iu,
  /(?<!\p{L})(?:evening|soir|soirée|abend|sera|noite|noche|avond)(?!\p{L})/iu,
];
function sessionPeriods(text: string) {
  return periods
    .map((pattern, i) => (pattern.test(text) ? 1 << i : 0))
    .reduce((bits, period) => bits | period, 0);
}

// Do not volunteer a date, room number or past occurrence as a bridge
// to the current event. These are negative signals only. Requiring the
// same labels cannot establish that two events are identical.
function qualifiers(text: string) {
  const s = normalizeClockLabels(text);
  // Keep clock and date components ordered, including a trailing meridiem.
  const numbers = s.match(/\p{Nd}+(?:(?:[.:/-]|\s*h\s*)\p{Nd}+)*(?: [ap]m)?/gu) ?? [];
  const seasons = s.match(/(?<!\p{L})(?:spring|summer|autumn|fall|winter)(?!\p{L})/gu) ?? [];
  return new Set([...numbers, ...seasons, ...calendarLabels(s)]);
}
const historical =
  /(?<!\p{L})(?:previously|formerly|yesterday|last\s+(?:week|month|year|season|term|spring|summer|autumn|fall|winter)|l’an\s+dernier|la\s+veille|hier|ayer|gestern|ieri|ontem)(?!\p{L})/iu;

// A dated note may describe one completed visit even without a literal
// date. Only screen optional historical links. Never infer the truth,
// validity interval or state of a task from morphology.
const past =
  /(?<!\p{L})(?:was|were|did|had|went|took|came|made|gave|sent|saw|bought|brought|got|became|began|met|said|left|taught|paid|chose|built|wrote|found|ran|kept|drove|told|held|won|lost|flew|wore|drank|ate)(?!\p{L})/iu;
const descriptive =
  /(?<!\p{L})(?:is|are|has|every|usually|always|daily|weekly|monthly|annually|est|sont|chaque|ist|sind|es|son|cada|è|sono|é|são)(?!\p{L})/iu;
const present = /(?<!\p{L})(?:am|is|are|have|has)(?!\p{L})/iu;
// Compound past (for example, avoir or être followed by a past
// participle). Use only as a veto for an optional extra read.
const completed =
  /(?<!\p{L})(?:(?:ai|as|a|avons|avez|ont|suis|es|est|sommes|êtes|sont)\s+\p{L}{3,}é(?:e?s?)|(?:ho|hai|ha|abbiamo|avete|hanno)\s+\p{L}{2,}(?:at|it|ut)[oaie]|(?:he|has|ha|hemos|han)\s+\p{L}{2,}(?:ado|ido))(?!\p{L})/iu;
function pastOccurrence(prior: Row, query: Set<string>) {
  const { text } = prior.entry;
  if (
    historical.test(text) ||
    completed.test(text) ||
    /\b(?:have|has)\s+(?:(?:already|just|recently|now)\s+)?(?:[a-z]{3,}ed|taken|gone|chosen|done|given|seen|left|written|finished|been)\b/iu.test(
      text,
    ) ||
    past.test(text) ||
    /\b(?:looked|seemed|turned)\s+\p{L}/iu.test(text) ||
    (
      text
        .normalize("NFKC")
        .toLowerCase()
        .match(/[\p{L}\p{M}]+(?:['’][\p{L}\p{M}]+)?/gu) ?? []
    ).some((t) => relative.test(t))
  )
    return true;
  if (present.test(text)) return false;
  // A shared descriptive adjective and a participle following a preposition
  // are weak signals. Apply the regular ending only in a predicate position.
  return [
    ...text
      .toLowerCase()
      .matchAll(
        /\b([a-z]{3,}ed)\s+(?:the|a|an|this|these|in|at|on|to|for|from|up|down|out|into|with|by|off|[a-z]{3,}ing)\b/gu,
      ),
  ].some((match) => !query.has(match[1]!));
}

// One document may explain a decision without repeating much of the
// question. Within the same page a shared term outside the question
// can disambiguate the two observations. It must distinguish this
// passage from every other current item. A date alone cannot do it.
function distinguishingTerm(prior: Row, recent: Row, query: Set<string>, chosen: Row[]) {
  for (const term of prior.surface) {
    if (
      query.has(term) ||
      weak.has(term) ||
      !recent.surface.has(term) ||
      !/^\p{L}{5,}$/u.test(term) ||
      relative.test(term)
    )
      continue;
    if (!chosen.some((other) => other !== recent && other.surface.has(term))) return true;
  }
  return false;
}

/** Shared by the bounded page shortlist and final highlight selection.
 * Each must independently check visibility, subject and date. */
export function descriptiveConnection(prior: string, current: string, query: Set<string>) {
  return descriptive.test(prior) && sharesPhrase(prior, current, 2, (term) => !query.has(term));
}

// A calendar entry has no page in common with the earlier record.
// When each covers different parts of the question, require two
// distinctive terms directly connecting them. With a shared subject,
// an exact name or longer phrase can also supply that connection.
function appointmentLink(
  prior: Row,
  recent: Row,
  query: Set<string>,
  shared: number,
  extra: number,
  outside: number,
  exact: boolean,
) {
  if (!shared) {
    if (extra < 2 || outside < 2) return false;
    return (
      [...prior.surface].filter(
        (t) => !query.has(t) && recent.surface.has(t) && /^\p{L}{6,}$/u.test(t) && !weak.has(t),
      ).length >= 2
    );
  }
  return (
    outside >= 2 ||
    exact ||
    (outside > 0 &&
      shared >= 2 &&
      sharesPhrase(
        prior.entry.text,
        recent.entry.text,
        3,
        (term) => term.length >= 4 && !query.has(term),
      ))
  );
}

// Keep an existing strict subset rule. When both are in today's
// selection, a literal “today” on the weaker match cannot outweigh
// actual subject detail. Yesterday and tomorrow still distinguish them.
function coversMore(query: Set<string>, other: Row, current: Row, prior?: Row) {
  let adds = false,
    dayOnly = false,
    subject = false;
  for (const term of query) {
    const has = other.surface.has(term);
    if (current.surface.has(term) || prior?.surface.has(term)) {
      if (has) continue;
      if (!other.today || !current.today || !todayWord.test(term)) return false;
      dayOnly = true;
    } else if (has) {
      adds = true;
      if (!relative.test(term) && !weak.has(term)) subject = true;
    }
  }
  return adds && (!dayOnly || subject);
}

// A question can ask for an update plus one particular standing rule.
// Require an attribute unique to one candidate, in the same sentence as
// two subject words. A shorter modifier can break a tie on a shared title,
// never replace either of those two anchors.
function requestedDetail(rows: Row[], chosen: Row[], query: Set<string>, question: string) {
  const terms = [...query].filter(
    (t) => /^\p{L}{4,}$/u.test(t) && !relative.test(t) && !weak.has(t),
  );
  const unique = terms.filter(
    (t) => t.length >= 5 && rows.filter((r) => r.surface.has(t)).length === 1,
  );
  const modifiers = shortTerms(question);
  const labels = new Map(
    chosen.map((r) => [r, new Set([...r.surface, ...shortTerms(r.entry.text)])]),
  );
  return (prior: Row, recent: Row) => {
    const details = unique.filter((t) => prior.surface.has(t));
    if (!details.length) return false;
    const subject = terms.filter((t) => prior.surface.has(t) && recent.surface.has(t));
    if (subject.length < 2) return false;
    const distinct = [...subject, ...modifiers].filter(
      (t) =>
        labels.get(recent)?.has(t) &&
        !chosen.some((other) => other !== recent && labels.get(other)?.has(t)),
    );
    if (!distinct.length) return false;
    return prior.entry.text.split(/[.!?。！？]+/u).some((sentence) => {
      const part = words(sentence);
      if (subject.filter((t) => part.has(t)).length < 2 || !details.some((t) => part.has(t)))
        return false;
      const short = shortTerms(sentence);
      return distinct.some((t) => part.has(t) || short.has(t));
    });
  };
}

/** Require specific independent support for bringing up the past.
 * A page already connects its own observations. For appointments,
 * require extra links such as a shared name or a distinctive phrase. */
export function earlierContext(
  rows: Row[],
  chosen: Row[],
  query: Set<string>,
  question: string,
): { recent: Row; prior?: Row } | undefined {
  if (query.size < 3 || !rows.some((r) => r.entry.kind === "fact")) return;
  const addsDetail = requestedDetail(rows, chosen, query, question);
  const requested = qualifiers(question);
  const labels = new Map(chosen.map((r) => [r, qualifiers(r.entry.text)]));
  const slots = new Map(chosen.map((r) => [r, sessionPeriods(r.entry.text)]));
  const askedPeriod = sessionPeriods(question);
  const named = new Map(chosen.map((r) => [r, names(r.entry.text)]));
  const references = codes(query);
  const displayed = new Set(chosen.map((r) => r.entry.text));
  const pairs = rows
    .filter((r) => r.entry.kind === "fact")
    .flatMap((prior) => {
      const page = prior.entry.refs.find((r) => r.startsWith("wiki:"));
      const hits = common(query, prior.surface);
      if (
        !page ||
        !source(prior) ||
        displayed.has(prior.entry.text) ||
        common(references, prior.surface) !== references.size
      )
        return [];
      const period = sessionPeriods(prior.entry.text);
      if (period && askedPeriod && !(period & askedPeriod)) return [];
      const event = pastOccurrence(prior, query);
      const unfamiliar = [...qualifiers(prior.entry.text)].filter((k) => !requested.has(k));
      const oldCodes = codes(prior.surface);
      const oldNames = names(prior.entry.text);
      return chosen.flatMap((recent) => {
        if (!source(recent) || source(recent) === source(prior)) return [];
        const same = recent.entry.kind === "update" && recent.entry.refs.includes(page);
        if (!same && recent.entry.kind !== "scheduled") return [];
        const currentPeriod = slots.get(recent)!;
        if (currentPeriod && askedPeriod && !(currentPeriod & askedPeriod)) return [];
        if (currentPeriod && period && !(currentPeriod & period)) return [];
        let context = !event && !unfamiliar.some((k) => !labels.get(recent)?.has(k));
        const newerCodes = codes(recent.surface);
        if (disagree(oldCodes, newerCodes)) return [];
        const shared = [...query].filter(
          (t) => prior.surface.has(t) && recent.surface.has(t),
        ).length;
        const extra = common(query, recent.surface) - shared;
        const outside = links(prior, recent, query);
        const currentNames = named.get(recent)!;
        const exact =
          outside > 0 &&
          [...oldNames].some(
            (name) => currentNames.has(name) && !name.split(" ").some((t) => query.has(t)),
          );
        if (namesDisagree(oldNames, currentNames)) {
          // An independent exact name can still identify the current
          // record. Never transfer the mismatched name to its context.
          if (!exact) return [];
          context = false;
        }
        if (!hits) {
          // A passage without question words needs an independent
          // descriptive phrase identifying a person or place.
          if (
            extra < 2 ||
            outside < 2 ||
            !descriptiveConnection(prior.entry.text, recent.entry.text, query)
          )
            return [];
        } else if (!same) {
          if (!appointmentLink(prior, recent, query, shared, extra, outside, exact)) return [];
        } else if (hits > shared) {
          // This observation covers a part of the question missing
          // from the current one. Check each side adds its own detail.
          const split = shared > 0 && extra >= 2 && hits - shared >= 2;
          if (!(context && shared >= 2 && addsDetail(prior, recent))) {
            // The page link alone cannot break a tie between two
            // current events that share every cue in the question.
            if (
              !outside &&
              chosen.some(
                (other) =>
                  other !== recent &&
                  [...query].every((t) => !recent.surface.has(t) || other.surface.has(t)),
              )
            )
              return [];
            if (!outside && shared < 3 && !split) return [];
            if (hits < 2 && !exact && outside < 3) return [];
            if (!extra && !(shared >= 3 && outside > 0 && descriptive.test(prior.entry.text)))
              return [];
          }
        } else {
          // The earlier observation repeats a subject the current
          // passage already names. Require new information and a link
          // beyond the question, preferentially a distinguishing one.
          if (!extra) return [];
          const novel = [...prior.surface].filter(
            (t) => !query.has(t) && !recent.surface.has(t) && /\p{L}/u.test(t),
          );
          if (novel.length < 2) return [];
          const distinct =
            [...query].filter((t) => !relative.test(t) && recent.surface.has(t)).length >= 2 &&
            !disagree(oldNames, currentNames) &&
            distinguishingTerm(prior, recent, query, chosen);
          if (!distinct) {
            if (hits < 2 && !exact && outside < 3) return [];
            if (outside < 2 || (!exact && shared + outside < 4)) return [];
            context &&= descriptive.test(prior.entry.text) || outside >= 3;
          }
        }
        // Do not let a weak joint match defeat a more specific current
        // one covering the same terms. A tie can still need both records.
        const score = hits + extra;
        if (chosen.some((other) => other !== recent && coversMore(query, other, recent, prior)))
          return [];
        return [{ prior, recent, context, score }];
      });
    })
    .sort((a, b) => b.score - a.score);
  // When past visits or equally ranked notes point to a single current
  // source, spend a read on that source alone. Neither the old text nor
  // a reference to it belongs in the opening.
  const visible = pairs.filter((p) => p.context);
  const best = visible[0] ?? pairs[0];
  if (!best) return;
  const pool = visible.length ? visible : pairs;
  if (pool.some((p) => p.score === best.score && p.recent !== best.recent)) return;
  return visible.length && visible[1]?.score !== best.score
    ? { recent: best.recent, prior: best.prior }
    : { recent: best.recent };
}

function competing(a: OrientationCandidate, b: OrientationCandidate) {
  return (
    a.kind === "scheduled" &&
    b.kind === "scheduled" &&
    a.at < (b.until ?? b.at) &&
    b.at < (a.until ?? a.at)
  );
}

// A lone word plus the title common to both selected records adds
// nothing about which version is meant. Prefer a link to one specific
// passage, such as a location that only the booking confirms.
function independentLink(row: Row, selected: Row[], query: Set<string>) {
  for (const word of row.surface) {
    if (
      !query.has(word) &&
      /\p{L}/u.test(word) &&
      selected.filter((s) => s.surface.has(word)).length === 1
    )
      return true;
  }
  return false;
}

// Three-letter subjects (including short names) can distinguish two
// otherwise similar records. A short word alone never permits a read.
function shortTerms(s: string) {
  return new Set(
    (
      s
        .normalize("NFKC")
        .toLowerCase()
        .match(/(?<![\p{L}\p{M}])\p{L}{3}(?![\p{L}\p{M}])/gu) ?? []
    ).filter((t) => !weak.has(t)),
  );
}
const weak = new Set(
  "and are but can did for get has had her him his how its may new not now off one our out she the was who why you une les des sur aux que los las del por una die das für mit der den und ich von wie bei avec dans pour mais alors para como pela pelo dalla delle della degli voor naar mijn meer eine einen einer beim seit heute".split(
    " ",
  ),
);

// A broad request about today's schedule should not cause more reads
// just because several similarly labelled calendars are connected.
export function namesBooking(query: Set<string>, title: Set<string>, withDay = false) {
  const cues = [...title].filter((t) => query.has(t) && !relative.test(t) && !weak.has(t));
  // For date selection the caller also checks the complete adjacent title.
  // Keep the stronger threshold for opening multiple copies or comparing them.
  return cues.length >= 2 || (withDay && title.size === 1 && (cues[0]?.length ?? 0) >= 5);
}

// With an explicit comparison, both sources can be needed even if one
// repeats the other’s words. Keep that exception to the second read.
const comparing =
  /(?<!\p{L})(?:both|each|two|between|separately|compare|versus|neither|deux|chacun|chaque|ambos|ambas|entre|dos|beide|beiden|zwischen|zwei|entrambi|ciascuno|dois|duas)(?!\p{L})/iu;

// Parallel questions ("which ... and which ...") explicitly ask
// for two answers even when both use the very same subject words.
const parallel =
  /(?<!\p{L})(which|what|who|where|when|how|quel(?:le)?s?|qui|quoi|où|quand|qué|cuál|quién|cuándo|quale|quali|dove|che|quem|onde|welche[rsmn]?|wer|wann|wie|wat|welk|waar)(?!\p{L}).{3,192}?\s(?:and|und|et|en|y|e)\s+\1(?!\p{L})/iu;

export function comparesOptions(question: string) {
  return comparing.test(question) || parallel.test(question);
}

// A compound word can disambiguate a current record in languages where
// a noun and its modifier are written together. Only an additional cue
// beside exact matches. It does not qualify a record for reading by itself.
function compound(row: Row, query: Set<string>) {
  if (common(query, row.surface) < 2) return false;
  for (const key of query) {
    if (row.surface.has(key) || !/^\p{L}{4,}$/u.test(key) || weak.has(key) || relative.test(key))
      continue;
    for (const word of row.surface) {
      if (
        word.length >= key.length + 4 &&
        (word.startsWith(key) || word.endsWith(key)) &&
        /^\p{L}+$/u.test(word)
      )
        return true;
    }
  }
  return false;
}

/** Use the three available reads on distinct parts of the question.
 * Partial matches remain visible as links. A redundant clue can still
 * matter when the records disagree or two commitments overlap. */
export function proposeOriginals(
  chosen: Row[],
  query: Set<string>,
  question: string,
  pair?: ReturnType<typeof earlierContext>,
  all: Row[] = chosen,
): Omit<HighlightCandidate, "sourceId" | "revision">[] {
  const compare = comparesOptions(question);
  // A question can name two alternatives without asking for a comparison.
  // A bare disjunction is weaker. Require a second overlapping clue.
  const either = /(?<!\p{L})(?:or|oder|oppure|ou)(?!\p{L})/iu.test(question);
  const short = shortTerms(question);
  const modifiers = new Set(
    chosen.filter((r) => common(short, shortTerms(r.entry.text)) || compound(r, query)),
  );
  const remaining = new Set(query);
  const references = codes(query);
  // A title can mention a weekday without being scheduled on it. Use
  // the same word segmentation and plural handling on both sides.
  const days = new Set(calendarWords(question).flatMap((label) => [...words(label)]));
  const eligible = (pair?.prior ? [pair.prior, ...chosen] : chosen).filter(
    (r) =>
      (r.entry.kind === "scheduled" || r.entry.kind === "update" || r.entry.kind === "fact") &&
      source(r) &&
      (r === pair?.prior ||
        [...r.surface].some(
          (term) =>
            query.has(term) &&
            ((!relative.test(term) && !days.has(term)) ||
              modifiers.has(r) ||
              (compare &&
                chosen.some(
                  (other) =>
                    other !== r && common(query, other.surface) > 1 && links(r, other, query) >= 2,
                ))),
        )) &&
      (!references.size || !disagree(references, codes(r.surface))),
  );
  // A synthesized update can depend on several older originals. Use
  // otherwise idle slots only when the question identifies one such row.
  if (!eligible.length && !pair && chosen.some((row) => row.entry.joint)) {
    // A repeated headline can hide a different set of witnesses in the shortlist.
    const related = all.filter(
      (row) =>
        row.entry.kind === "update" &&
        [...row.surface].filter(
          (t) =>
            query.has(t) && !weak.has(t) && !relative.test(t) && !days.has(t) && monthTerm(t) === t,
        ).length >= 2 &&
        (!references.size || common(references, codes(row.surface)) === references.size),
    );
    if (related.length === 1 && related[0]!.entry.joint && chosen.includes(related[0]!)) {
      const { entry, line } = related[0]!;
      return entry.refs
        .slice(1)
        .map((ref) => ({ line, documentId: ref.slice(7), scheduled: false, joint: true as const }));
    }
  }
  const candidates = [...eligible];
  const selected: Row[] = [];
  const paired = (r: Row) => Number(r === pair?.prior || r === pair?.recent);
  const connection = (r: Row) => Math.max(0, ...selected.map((s) => links(r, s, query)));
  while (selected.length < 3 && candidates.length) {
    candidates.sort(
      (a, b) =>
        b.identifiers - a.identifiers ||
        paired(b) - paired(a) ||
        common(remaining, b.surface) - common(remaining, a.surface) ||
        connection(b) - connection(a) ||
        common(query, b.surface) - common(query, a.surface) ||
        b.matched - a.matched ||
        Number(b.today) - Number(a.today),
    );
    const row = candidates.shift()!;
    if (selected.some((s) => source(s) === source(row))) continue;
    const second =
      (compare || (either && common(query, row.surface) >= 2)) &&
      selected.filter((s) => s !== pair?.prior).length === 1 &&
      (!pair?.prior || common(query, row.surface) >= 3);
    if (
      !row.identifiers &&
      !paired(row) &&
      !second &&
      !selected.some((s) => competing(row.entry, s.entry))
    ) {
      const cues = new Set([...row.surface].filter((k) => query.has(k)));
      // With a question already split across two linked passages, a
      // different page can repeat a word from each. Keep its link, but
      // require either new detail or a connection for the last original.
      if (
        selected.length === 2 &&
        pair?.prior &&
        selected.includes(pair.prior) &&
        selected.includes(pair.recent) &&
        !row.entry.refs.some(
          (ref) => ref.startsWith("wiki:") && selected.some((s) => s.entry.refs.includes(ref)),
        ) &&
        !connection(row) &&
        common(remaining, row.surface) < 2 &&
        row.surface.size > 3 &&
        !sharesPhrase(question, row.entry.text, 2, (term) => remaining.has(term))
      )
        continue;
      // A strict subset alone adds no evidence of which event is meant.
      if (
        selected.some(
          (s) =>
            (!modifiers.has(row) || modifiers.has(s)) &&
            coversMore(query, s, row) &&
            !row.entry.refs.some((ref) => ref.startsWith("wiki:") && s.entry.refs.includes(ref)),
        )
      )
        continue;
      // Once a specific subject has been established, spend the
      // final read on a new keyword if it connects or uniquely points to
      // a short label. A single match buried in a long text is too weak.
      if (
        cues.size === 1 &&
        !modifiers.has(row) &&
        selected.some((s) => common(query, s.surface) > (selected.length === 2 ? 1 : 2)) &&
        !(
          common(remaining, row.surface) &&
          (independentLink(row, selected, query) ||
            ((row.surface.size <= 3 || [...cues].some((k) => k.length >= 8 && /\p{L}/u.test(k))) &&
              !eligible.some((other) => other !== row && common(cues, other.surface))))
        )
      )
        continue;
    }
    selected.push(row);
    for (const term of row.surface) remaining.delete(term);
  }
  // The current event gets the first chance to replace a short label.
  if (pair) selected.sort((a, b) => Number(a === pair.prior) - Number(b === pair.prior));
  return selected.map((row) => ({
    line: row.line,
    documentId: source(row)!.slice(7),
    scheduled: row.entry.kind === "scheduled",
    ...(pair?.prior === row ? { companionId: source(pair.recent)!.slice(7) } : {}),
  }));
}
