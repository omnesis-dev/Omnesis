// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { comparisonFields, routingTransition } from "../knowledge/routing-values.js";
import { routingTerms } from "../knowledge/cue-index.js";
import type Database from "better-sqlite3";

function signals(body: string) {
  const text = body
    .normalize("NFKC")
    .toLowerCase()
    .replace(/https?:\/\/\S+/gu, " ");
  const fields = comparisonFields(text);
  const words = new Set(routingTerms(text).filter((w) => /^\p{L}+$/u.test(w)));
  const outcomes = new Set(
    [...text.matchAll(new RegExp(routingTransition, "giu"))].map((match) => match[0]),
  );
  const negative = /(?<!\p{L})(?:no|not|never|ne|pas|nicht|non|sin)(?!\p{L})|未|不/iu.test(text);
  return { fields, words, outcomes, negative };
}

/** A repeated subject is usually routine. Look for a changed literal or a
 * different status on a shared subject. This selects a pair to inspect, never
 * a fact to publish. The caller has already checked both documents in this
 * read transaction. Retain neither text nor terms outside the plan. */
export function repeatedSubject(db: Database.Database) {
  const rows = new Map<string, ReturnType<typeof signals> | null>();
  const read = db.prepare<[string], { opening: string | null }>(
    `SELECT CASE WHEN octet_length(content)<=8192 THEN substr(content,1,1024) END AS opening FROM documents WHERE id=?`,
  );
  function opening(id: string) {
    if (!rows.has(id) && rows.size < 16) {
      const text = read.get(id)?.opening;
      rows.set(id, text ? signals(text) : null);
    }
    return rows.get(id);
  }
  return (a: string, b: string) => {
    const first = opening(a),
      second = opening(b);
    if (!first || !second) return false;
    for (const [field, value] of first.fields) {
      const prior = second.fields.get(field);
      if (value && prior && prior !== value) return true;
    }
    if (!first.outcomes.size && !second.outcomes.size) return false;
    if (
      first.negative === second.negative &&
      first.outcomes.size === second.outcomes.size &&
      [...first.outcomes].every((w) => second.outcomes.has(w))
    )
      return false;
    return [...first.words].some((w) => !routingTransition.test(w) && second.words.has(w));
  };
}
