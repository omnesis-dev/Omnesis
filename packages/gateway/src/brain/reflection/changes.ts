// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { comparisonFields, routingTransition } from "../knowledge/routing-values.js";
import { routingReferences, routingTerms } from "../knowledge/routing-terms.js";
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

// A status can be the first line of a short untitled record. Require the
// ticket itself and an explicit transition in that line. Never infer a
// decision from an example, a link, quoted history or a clipped opening.
function statusSubject(body: string, spelling: string) {
  if (
    /[?？<>"“”«»]|https?:\/\/|\b(?:forwarded|unsubscribe|sponsored|advertisement|promotion|promoted|coupon|example|sample|template)\b/u.test(
      body,
    ) ||
    /^(?:on .+ wrote:|-----original message-----)\s*$/mu.test(body)
  )
    return;
  const first = body.split(/[.!。\r\n]/u, 1)[0]!.trim();
  const change = routingTransition.exec(first);
  if (!change || change.index + change[0].length !== first.length) return;
  const [start, link, extra] = first.slice(0, change.index).split(spelling);
  if (
    extra !== undefined ||
    link === undefined ||
    !/^(?:[:–—-]|is|was|has been|est|ist|wurde)?$/u.test(link.trim())
  )
    return;
  return start!.trim();
}

/** Use a single budget for all openings in this read transaction. The caller
 * supplies only visible originals. The comparison pass has first use. */
export function reflectionOpenings(db: Database.Database) {
  const rows = new Map<string, ReturnType<typeof signals> | null>();
  const read = db.prepare<[string], { opening: string | null; bytes: number }>(
    `SELECT CASE WHEN octet_length(content)<=8192 THEN substr(content,1,1024) END AS opening,
     octet_length(content) AS bytes FROM documents WHERE id=?`,
  );
  let remaining = 16;
  function opening(id: string) {
    if (!rows.has(id) && remaining) {
      remaining--;
      const text = read.get(id)?.opening;
      rows.set(id, text ? signals(text) : null);
    }
    return rows.get(id);
  }
  function statuses(ids: string[]) {
    const index = new Map<string, { id: string; subject: string } | null>();
    // A second mention, even without a clear status, makes the referral
    // ambiguous. Do not pick a winner if the sample exceeds our budget.
    if (ids.length > remaining) return index;
    remaining -= ids.length;
    for (const id of ids) {
      const row = read.get(id);
      if (!row?.opening) continue;
      const body = row.opening.normalize("NFKC").trim().toLowerCase();
      const refs = routingReferences(body);
      for (const [code, spelling] of refs) {
        const subject =
          !index.has(code) && refs.size === 1 && Buffer.byteLength(row.opening) === row.bytes
            ? statusSubject(body, spelling)
            : undefined;
        index.set(code, subject === undefined ? null : { id, subject });
      }
    }
    return index;
  }
  function changed(a: string, b: string) {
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
  }
  return { changed, statuses };
}
