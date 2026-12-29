// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createHmac, randomBytes } from "node:crypto";
import { hostTimeZone, normalizeTimeZone, type AgentEvent } from "@omnesis/core";
import {
  calendarLocales,
  normalizeClockLabels,
  relativeDay,
} from "../brain/knowledge/calendar-cues.js";
import { isRoutingReference, routingTerms } from "../brain/knowledge/cue-index.js";
import { rankingWord, words } from "../brain/knowledge/orientation-openings.js";
import { isBrainExcludedSource } from "../brain/source-exclusion.js";
import { withoutOwnerContext } from "./optional-context.js";
import { openOriginals } from "./open-originals.js";
import { RecallTrace, type RecallExperience } from "./recall-lesson.js";
import type { HighlightContext } from "../brain/knowledge/orientation-types.js";
import type { EarlierSearch } from "./recall-changes.js";
import type { OriginalRead } from "./returning-store.js";
import type { TurnContextReads } from "./turn-context.js";
import type { CitationReads, DocumentPort, ToolContext } from "@omnesis/agent";

type Turn = Pick<ToolContext, "sessionId" | "messageId">;
type Access = {
  callerId: string;
  text: string;
  reads: TurnContextReads;
  allowed: () => boolean;
  timeZone?: string;
  documents: DocumentPort;
  citations: CitationReads;
};

const HOUR = 3_600_000;
const MAX_ROWS = 3;
const MAX_QUESTION_CHARS = 1024;
const MAX_QUESTION_TERMS = 32;
const MAX_QUALIFIERS = 16;
interface Route {
  questionFingerprint: string;
  links?: string;
  recovery?: { fingerprint: string; since: number };
  scope: string;
  terms: Set<string>;
  anchors: Set<string>;
  refs: Set<string>;
  rows: OriginalRead[];
  at: number;
  uses: number;
}

function weight(route: Route, now: number) {
  return route.uses * Math.pow(0.5, (now - route.at) / HOUR);
}

// Named calendar qualifiers split otherwise identical questions too.
// Keep the main-thread check lexical. No recognizer or stored query text.
function calendarLabels() {
  const names = new Set([
    "last",
    "next",
    "previous",
    "sept",
    "noon",
    "midnight",
    "morning",
    "afternoon",
    "evening",
    "night",
    "week",
    "month",
    "year",
    "dernier",
    "dernière",
    "prochain",
    "prochaine",
    "aujourd",
    "pasado",
    "pasada",
    "próximo",
    "próxima",
  ]);
  for (const locale of calendarLocales) {
    const weekday = new Intl.DateTimeFormat(locale, { weekday: "long", timeZone: "UTC" });
    const month = new Intl.DateTimeFormat(locale, { month: "long", timeZone: "UTC" });
    const shortMonth = new Intl.DateTimeFormat(locale, { month: "short", timeZone: "UTC" });
    const shortDay = new Intl.DateTimeFormat(locale, { weekday: "short", timeZone: "UTC" });
    for (let i = 0; i < 12; i++) {
      const date = Date.UTC(2024, i, 1);
      names.add(month.format(date).toLowerCase());
      names.add(shortMonth.format(date).toLowerCase().replace(/\.$/u, ""));
    }
    for (let i = 0; i < 7; i++) {
      const text = weekday.format(Date.UTC(2024, 0, i + 1)).toLowerCase();
      names.add(text.split("-")[0]!);
      const short = shortDay
        .format(Date.UTC(2024, 0, i + 1))
        .toLowerCase()
        .replace(/\.$/u, "");
      // Bare two-letter abbreviations collide with everyday verbs and pronouns.
      if (short.length >= 3) names.add(short);
    }
  }
  return names;
}
let calendar: ReadonlySet<string> | undefined;

// General search can tolerate neighbouring numbers. Automatically opening
// an original must preserve even short codes, leading zeroes and the order
// of date components. Keep these qualifiers separate from the positive
// anchors so a shared small number cannot by itself trigger a read.
function normalizeLabels(text: string) {
  return normalizeClockLabels(text)
    .replace(/(?<=\p{L})[-_/‐‑–](?=\p{Nd})/gu, "")
    .replace(/(?<=\p{Nd})[-_/‐‑–](\p{L}{1,2})(?![\p{L}\p{Nd}])/gu, "$1")
    .replace(/(?<![\p{L}\p{Nd}])(\d+)(?:st|nd|rd|th)(?![\p{L}\p{Nd}])/gu, "$1");
}

// The same originals can be quoted in a different order. Groups are
// bounded to three distinct documents by the citation observer below.
function sameGroup(a: OriginalRead[], b: OriginalRead[], match: "ids" | "versions" = "versions") {
  if (a.length !== b.length) return false;
  return a.every((row) => {
    const other = b.find((r) => r.documentId === row.documentId && r.sourceId === row.sourceId);
    return !!other && (match === "ids" || row.revision === other.revision);
  });
}

/** Only a matching question with at least one shared citation cue can reuse
 * the group. Never silently choose between equally good competing routes. */
function select(
  routes: Route[],
  scope: string,
  terms: Set<string>,
  refs: Set<string>,
  now: number,
) {
  const ranked = routes
    .flatMap((route) => {
      if (
        route.scope !== scope ||
        [...refs].some((ref) => !route.terms.has(ref)) ||
        [...route.refs].some((ref) => !terms.has(ref))
      )
        return [];
      const shared = [...terms].filter((t) => route.terms.has(t));
      if (
        !shared.some((t) => route.anchors.has(t)) ||
        (![...refs].some((ref) => route.refs.has(ref)) &&
          (shared.length < 2 || shared.length * 2 < Math.min(route.terms.size, terms.size)))
      )
        return [];
      return [{ route, score: (shared.length * 2) / (route.terms.size + terms.size) }];
    })
    .sort((a, b) => b.score - a.score || weight(b.route, now) - weight(a.route, now));
  const best = ranked[0];
  if (!best) return;
  // Distinct questions can lead to the same group. Check every top tie
  // in case a competing group ranks behind several identical answers.
  if (
    ranked.some(
      ({ score, route }) => score === best.score && !sameGroup(route.rows, best.route.rows),
    )
  )
    return;
  return best.route;
}

/** Volatile routing hints only. The key and the bounded, per-caller hints
 * never leave this service. Neither a question nor an answer nor any source
 * text is retained. Each match must reopen the entire group on the live port. */
export class ReturningEvidence {
  private readonly key = randomBytes(32);
  private routes: Route[] = [];
  private generation = 0;

  // The repository stamps ingestion in wall time, independently of the
  // owner clock used for local dates and expiry.
  constructor(private readonly ingestClock: () => number = () => Date.now()) {}

  clear() {
    this.generation++;
    this.routes = [];
  }

  private digest(text: string) {
    return createHmac("sha256", this.key).update(text).digest("base64url");
  }

  begin(access: Access) {
    try {
      return this.start(access);
    } catch {
      return;
    }
  }

  private start({ callerId, text, reads, allowed, documents, citations, timeZone }: Access) {
    if (text.length > MAX_QUESTION_CHARS || withoutOwnerContext(text)) return;
    const source = reads.ownerOrientation;
    const fence = source?.originalFence;
    if (!source || !fence || !reads.contextErasureGeneration || !callerId || !allowed()) return;
    const clock = reads.ownerClock ?? Date.now;
    const start = clock();
    this.routes = this.routes.filter((row) => start >= row.at && start - row.at < 6 * HOUR);
    const key = (term: string) => this.digest(term);
    const question = normalizeLabels(text);
    if (question.length > MAX_QUESTION_CHARS) return;
    const normalized = routingTerms(question);
    const names = (calendar ??= calendarLabels());
    const namedDate = (word: string) => names.has(word) || relativeDay.test(word);
    const labels = (question.match(/[\p{L}\p{M}\p{Nd}]+/gu) ?? []).filter((word, i, words) => {
      if (word === "am" || word === "pm") return /\p{Nd}/u.test(words[i - 1] ?? "");
      if (word === "this") return namedDate(words[i + 1] ?? "");
      return /\p{Nd}/u.test(word) || namedDate(word);
    });
    // Shared words or a reference can survive a change of person.
    // Preserve capitalized names and abbreviations inside a sentence
    // in the qualifier hash, even when they also count as ranking terms.
    const original = text.normalize("NFKC");
    for (const token of original.matchAll(
      /(?<![\p{L}\p{M}\p{N}])\p{Lu}[\p{L}\p{M}]+(?![\p{L}\p{M}\p{N}]|[-_/‐‑–]\p{N})/gu,
    )) {
      if (namedDate(token[0].toLowerCase())) continue;
      const before = original.slice(0, token.index).trimEnd();
      if (before && !/[\p{Sentence_Terminal}¿¡]$/u.test(before))
        labels.push("name:" + token[0].toLowerCase());
    }
    // Never discard a conflicting qualifier at the end of a long question.
    if (normalized.length > MAX_QUESTION_TERMS || labels.length > MAX_QUALIFIERS) return;
    const qualifiers = key(JSON.stringify(labels));
    // A bare number can agree with a marked ticket in context. Only an
    // explicit reference on both sides may match without further context.
    const cueKey = (term: string) => key(term.startsWith("#") ? term.slice(1) : term);
    const terms = new Set(normalized.map(cueKey));
    const refs = new Set(normalized.filter(isRoutingReference).map(cueKey));
    if (!refs.size && terms.size < 2) return;
    const day = new Intl.DateTimeFormat("en-CA", {
      timeZone: normalizeTimeZone(timeZone) ?? hostTimeZone(),
    });
    const stamp = (rows: OriginalRead[], earlier?: EarlierSearch) => {
      const generation = reads.contextErasureGeneration?.();
      if (!Number.isSafeInteger(generation) || generation! < 0 || !allowed()) return;
      const { excludedSources } = source.settings();
      if (rows.some((r) => isBrainExcludedSource(excludedSources, r.sourceId))) return;
      if (earlier && excludedSources.length) return;
      const corpus = fence(rows, earlier);
      if (!corpus) return;
      return key(
        JSON.stringify([
          callerId,
          qualifiers,
          generation,
          excludedSources,
          day.resolvedOptions().timeZone,
          day.format(clock()),
          corpus,
        ]),
      );
    };
    const scope = stamp([]);
    if (!scope) return;
    const links = (rows: OriginalRead[]) => {
      const edges = fence.links?.(rows);
      return edges ? key(edges) : undefined;
    };
    const connected = (r: Route) => !r.links || links(r.rows) === r.links;
    let selectedFrom = this.routes;
    const candidate = select(selectedFrom, scope, terms, refs, start);
    const route = candidate && connected(candidate) ? candidate : undefined;
    // A concurrent answer can change the winner without any database
    // write. Routes are immutable, so only reconsider a replaced list.
    const stillSelected = () => {
      if (!route || selectedFrom === this.routes) return true;
      const winner = select(this.routes, scope, terms, refs, clock());
      if (!winner || !sameGroup(route.rows, winner.rows)) return false;
      selectedFrom = this.routes;
      return true;
    };
    // A new group or place qualifies the question even if the old
    // citation omitted it. Exact repeats and groups keep the parallel read.
    const compare = route?.rows.length === 1 && [...terms].some((t) => !route.terms.has(t));
    const challenges = (view: HighlightContext) =>
      route &&
      view.candidates.some(({ documentId, line, companionId }) => {
        if (companionId || documentId === route.rows[0]!.documentId) return false;
        // Match the brief's ranking vocabulary only for this comparison.
        // The remembered terms, dates and references remain exact.
        const title = words(normalizeLabels(line[2] ?? ""));
        const matches = normalized.filter((t) => title.has(rankingWord(t))).map(cueKey);
        return (
          matches.some((t) => route.anchors.has(t)) && matches.some((t) => !route.terms.has(t))
        );
      });
    const generation = this.generation;
    const current = (rows: OriginalRead[], mode?: "inherited") => {
      try {
        return (
          generation === this.generation &&
          clock() >= start &&
          clock() - start < HOUR &&
          (!route || (clock() - route.at < 6 * HOUR && stillSelected() && connected(route))) &&
          // Even a continuation must recheck these exact source versions.
          // Only the *new* instructions and quotes also depend on all the
          // other sources having stayed still throughout the tool call.
          (mode === "inherited" ? !!stamp(rows) : stamp(rows) === scope)
        );
      } catch {
        return false;
      }
    };
    const anchors = new Set<string>();
    const cited = new Map<string, OriginalRead>();
    let invalid = false;
    const trace = new RecallTrace(key, this.ingestClock);
    const ownerQuestion = key(JSON.stringify([callerId, text]));
    const competing = () => this.routes.filter((r) => r.questionFingerprint === ownerQuestion);
    // The graph can change even when the documents and source counts do
    // not. Recheck it after each wait and once more before carrying a hit.
    let offered: Route | undefined;
    const eligible = (match: Route) => {
      const live = competing();
      return (
        !!match.recovery &&
        live.length === 1 &&
        live[0] === match &&
        clock() >= match.at &&
        clock() - match.at < 6 * HOUR &&
        current(match.rows) &&
        (route === match || connected(match)) &&
        (scope === match.scope ||
          stamp(match.rows, { since: match.recovery.since, question: text }) === match.scope)
      );
    };
    const recall: RecallExperience = (...args) => {
      try {
        if (invalid || source.settings().excludedSources.length) return;
        const observation = trace.search(...args);
        if (!observation?.fingerprint) return observation;
        const matches = competing();
        const match = matches[0];
        if (matches.length !== 1 || match?.recovery?.fingerprint !== observation.fingerprint)
          return observation;
        if (!eligible(match)) return observation;
        offered = match;
        return {
          ...observation,
          pair: {
            ids: match.rows.map((r) => r.documentId),
            valid: () => !invalid && eligible(match),
          },
        };
      } catch {
        return;
      }
    };
    const reopen = route
      ? (turn: Turn, signal: AbortSignal) =>
          openOriginals(turn, signal, documents, citations, current, route.rows)
      : undefined;
    return {
      recall,
      prepare: compare ? undefined : reopen,
      excerpts:
        !route || compare
          ? (
              turn: Turn,
              signal: AbortSignal,
              view: HighlightContext | undefined,
              selected: (mode?: "inherited") => boolean,
            ) => {
              // Even when no opening fits, multiple matching bookings
              // leave the changed question for a deliberate read.
              if (route && view?.ambiguousBooking) return;
              if (!view || (route && !challenges(view))) return reopen?.(turn, signal);
              // The replacement must be one unambiguous current original.
              // Leave competing links for an explicit read.
              if (route && view.candidates.length !== 1) return;
              // A dated assertion must qualify again on each later turn.
              if (view.validUntil !== undefined) invalid = true;
              return openOriginals(
                turn,
                signal,
                documents,
                citations,
                (rows, mode) => current(rows, mode) && selected(mode),
                view.candidates,
                view,
              );
            }
          : undefined,
      observe: (event: AgentEvent) => {
        if (invalid) return;
        try {
          if (event.type === "agent.error") {
            invalid = true;
            return;
          }
          if (event.type === "agent.tool.result") {
            // A refusal can hide a missing premise. A cited analytics row
            // cannot be reopened by the document port. Never learn a subset.
            const result = event.payload.result;
            invalid =
              result.kind === "error" ||
              result.kind === "cite_record.recorded" ||
              (result.kind === "structured" &&
                result.resultType === "conversation.clarification") ||
              ((result.kind === "annotate.batch" ||
                result.kind === "document.batch" ||
                result.kind === "search.batch") &&
                result.items.some((item) => item.kind === "error"));
            return;
          }
          if (event.type === "agent.citation") {
            const { documentId, ref, quote } = event.payload;
            const revision = citations.deliveredSourceRevision(event.payload, documentId, "whole");
            if (
              !revision ||
              !quote?.trim() ||
              ref.documentId !== documentId ||
              !ref.sourceId ||
              documentId.length > 256 ||
              revision.length > 256 ||
              ref.sourceId.length > 256
            ) {
              invalid = true;
              return;
            }
            const prior = cited.get(documentId);
            if (prior && prior.revision !== revision) {
              invalid = true;
              return;
            }
            cited.set(documentId, { documentId, sourceId: ref.sourceId, revision });
            if (cited.size > MAX_ROWS) {
              invalid = true;
              return;
            }
            const evidence = (quote + " " + (ref.title ?? "")).slice(0, 4096);
            const shared = routingTerms(normalizeLabels(evidence))
              .map(cueKey)
              .filter((term) => terms.has(term));
            for (const term of shared) anchors.add(term);
            trace.citation(documentId, ref.title ?? "", quote, shared.length > 0);
          } else if (event.type === "agent.message.end") {
            invalid = true;
            const rows = [...cited.values()];
            if (
              event.payload.stopReason !== "end_turn" ||
              event.payload.failure ||
              !anchors.size ||
              !rows.length ||
              !current(rows)
            )
              return;
            if (
              rows.some(
                (r) =>
                  citations.deliveredSourceRevision(event.payload, r.documentId, "whole") !==
                  r.revision,
              )
            )
              return;
            const learned = trace.result(rows, text);
            if (learned === false) {
              // An ungrounded recovery casts doubt on earlier answers
              // to this exact question. Drop the shortcut.
              this.routes = this.routes.filter((r) => r.questionFingerprint !== ownerQuestion);
              return;
            }
            const now = clock();
            const same = (r: Route) => sameGroup(r.rows, rows);
            const answers = competing();
            const earlier = answers.find((r) => r.recovery && same(r));
            // A cited direct hit can checkpoint an independent append.
            // Keep its original deadline, first ranking and versions.
            // Never promote a discarded result or resurrect an evicted one.
            if (!learned && (earlier || (offered && same(offered)))) {
              if (offered && offered === earlier && offered.recovery && scope !== offered.scope) {
                const since = trace.repeat(rows, offered.recovery.fingerprint);
                if (since !== undefined && eligible(offered)) {
                  const advanced = { ...offered, scope, recovery: { ...offered.recovery, since } };
                  this.routes = this.routes.map((r) => (r === offered ? advanced : r));
                }
              }
              return;
            }
            const prior = answers.find((r) => r.scope === scope && same(r));
            const edges = links(rows);
            if ((fence.links || learned) && !edges) return;
            const entry = {
              questionFingerprint: ownerQuestion,
              links: edges,
              recovery: learned,
              scope,
              terms,
              refs,
              anchors,
              rows,
              at: earlier?.at ?? now,
              uses: prior ? Math.min(8, 1 + weight(prior, now)) : 1,
            };
            // Replace only this question's answer for these originals.
            // Another question's identical group may still be a competitor.
            this.routes = [
              entry,
              ...this.routes.filter(
                (r) => r.questionFingerprint !== ownerQuestion || !sameGroup(r.rows, rows, "ids"),
              ),
            ]
              .sort((a, b) => weight(b, now) - weight(a, now))
              .slice(0, 32);
          }
        } catch {
          invalid = true;
        }
      },
    };
  }
}

export type ReturningTurn = NonNullable<ReturnType<ReturningEvidence["begin"]>>;
