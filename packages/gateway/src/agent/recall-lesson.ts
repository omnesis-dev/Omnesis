// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import type { ToolContext } from "@omnesis/agent";
import type { OriginalRead } from "./returning-store.js";

type Observation = { fingerprint?: string; delivered: () => void };
type Search = (
  query: string,
  selected: readonly string[],
  snapshot: string,
  deliveredWhole: (id: string) => boolean,
  alreadyRead?: readonly string[],
) => Observation | undefined;
export type RecallExperience = (
  ...args: Parameters<Search>
) => (Observation & { pair?: { ids: string[]; valid: () => boolean } }) | undefined;

type Delivery = ToolContext["deliverDocumentRead"];

/** Confirmation follows each exact document receipt through the provider.
 * A published result can still be discarded, shortened, or cancelled.
 * Without a deferred transport, publication itself confirms delivery. */
export function recallDelivery(deliver: Delivery, ids: string[], delivered?: () => void) {
  if (!deliver || !delivered) return { stage: deliver, accepted: delivered };
  const pending = new Set(ids);
  let published = false;
  const stage: Delivery = (id, commit, index) =>
    deliver(
      id,
      () => {
        commit();
        if (ids[index ?? 0] === id && pending.delete(id) && !pending.size && published) delivered();
      },
      index,
    );
  return {
    stage,
    accepted: () => {
      published = true;
      if (!pending.size) delivered();
    },
  };
}

// Short labels can lose every term in the ordinary search vocabulary.
// Keep a shared six-character window (three for unspaced scripts) for
// the lifetime of this check only. It can veto reuse, never authorize it.
const compact = (text: string) =>
  text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, "");
const width = 6;
function fragments(value: string) {
  const text = compact(value);
  const parts = new Set<string>();
  for (let i = width; i <= text.length; i++) parts.add(text.slice(i - width, i));
  for (const match of text.matchAll(
    /(?=([\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]{3}))/gu,
  ))
    parts.add(match[1]!);
  return parts;
}

export function sharedClue(first: string, second: string) {
  const left = fragments(first);
  const shared = [...fragments(second)].filter((piece) => left.has(piece));
  if (!shared.length || shared.length > 64) return;
  return (value: string) => {
    const text = compact(value);
    return shared.some((piece) => text.includes(piece));
  };
}

// A follow-up must carry an identifiable phrase across the two originals.
// Match a full phrase, including internal punctuation, within one title
// or one verified quotation. Never join fragments across fields.
function clue(query: string) {
  const normalize = (value: string) =>
    value.slice(0, 4096).normalize("NFKC").toLowerCase().replace(/\s+/gu, " ").trim();
  const phrase = normalize(query);
  if (phrase.length > 128) return;
  const ideographs = /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]{3,}$/u.test(phrase);
  const parts = phrase.match(/[\p{L}\p{N}]+/gu) ?? [];
  if (!ideographs && compact(phrase).length < (parts.length > 1 ? width : 8)) return;
  return (value: string) => {
    const text = normalize(value);
    if (ideographs) return text.includes(phrase);
    for (let pos = text.indexOf(phrase); pos >= 0; pos = text.indexOf(phrase, pos + 1)) {
      // Take two code units on each side for letters outside the BMP.
      const end = pos + phrase.length;
      if (
        !/[\p{L}\p{M}\p{N}]$/u.test(text.slice(Math.max(0, pos - 2), pos)) &&
        !/^[\p{L}\p{M}\p{N}]/u.test(text.slice(end, end + 2))
      )
        return true;
    }
    return false;
  };
}

/** A transient trace lasts for one turn. The only reusable product is
 * the first search digest and time, alongside the existing citation pair. */
export class RecallTrace {
  private attempts = 0;
  private first?: { fingerprint: string; ids: string[]; since: number };
  private next?: {
    prior: string[];
    ids: string[];
    matches: ReturnType<typeof clue>;
    grounded: Set<string>;
  };

  constructor(
    private readonly digest: (key: string) => string,
    private readonly ingestClock: () => number,
  ) {}

  search: Search = (query, selected, snapshot, deliveredWhole, skipped) => {
    this.attempts++;
    if (this.next) return;
    if (this.first) {
      const prior = this.first.ids.filter(
        (id) => (!skipped?.length || skipped.includes(id)) && deliveredWhole(id),
      );
      return {
        delivered: () => {
          this.next ??= { prior, ids: [...selected], matches: clue(query), grounded: new Set() };
        },
      };
    }
    if (skipped?.length) return;
    const fingerprint = this.digest(JSON.stringify([query, selected, snapshot]));
    return {
      fingerprint,
      delivered: () => {
        this.first ??= { fingerprint, ids: [...selected], since: this.ingestClock() };
      },
    };
  };

  citation(id: string, title: string, quote: string, onTopic: boolean) {
    const next = this.next;
    // The chain starts with an original matching the question. Its
    // verified quote or title must also supply the follow-up phrase.
    if (!next?.matches || (next.prior.includes(id) && !onTopic)) return;
    if (next.matches(title) || next.matches(quote)) next.grounded.add(id);
  }

  /** Advance the arrival watermark only after a confirmed single batch
   * delivered both originals, irrespective of their citation order. */
  repeat(rows: OriginalRead[], fingerprint: string) {
    const { first } = this;
    return first?.fingerprint === fingerprint &&
      rows.every((row) => first.ids.includes(row.documentId))
      ? first.since
      : undefined;
  }

  /** Leave ordinary single searches alone. An incomplete or ungrounded
   * recovery must not teach either a direct opening or a reranking. */
  result(
    rows: OriginalRead[],
    ownerText: string,
  ): { fingerprint: string; since: number } | false | undefined {
    const { first, next } = this;
    if (
      this.attempts < 2 ||
      rows.length !== 2 ||
      rows.every((r) => first?.ids.includes(r.documentId))
    )
      return;
    if (
      !first ||
      !next ||
      next.matches?.(ownerText) ||
      !rows.every((r) => next.grounded.has(r.documentId))
    )
      return false;
    const missing = rows.filter((r) => !first.ids.includes(r.documentId));
    if (
      missing.length !== 1 ||
      !next.ids.includes(missing[0]!.documentId) ||
      !rows.some((r) => next.prior.includes(r.documentId))
    )
      return false;
    return { fingerprint: first.fingerprint, since: first.since };
  }
}
