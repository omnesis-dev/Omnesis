// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import {
  isRoutingReference,
  routingReferences,
  routingTerms,
} from "@omnesis/gateway/src/brain/knowledge/routing-terms.js";

export type RecordText = { id: string; channel: string; title: string; body: string };
type Field = { canonical: string; spelling: string; qualifier: string };
type Instance = { root: RecordText; other: RecordText; shared: Set<string> };
export type Rule = {
  field: string;
  title: string;
  cue: string;
  channel: string;
  target: string;
  witnesses: Set<string>;
  diagnostics?: Set<string>;
  favour?: Set<string>;
  against?: Set<string>;
  contrasts?: number;
  aligned?: boolean;
};
export type Training = { question: string; records: RecordText[] };

const normalized = (s: string) => s.normalize("NFKC").toLowerCase();
export function fields(body: string) {
  const refs = routingReferences(body);
  const out: Field[] = [];
  if (refs.size > 6) return out;
  for (const [canonical, spelling] of refs) {
    const start = body.indexOf(spelling);
    if (start < 0 || start !== body.lastIndexOf(spelling)) continue;
    const before = body.slice(Math.max(0, start - 96), start).trimEnd();
    const label = before.match(/([\p{L}\p{M}]{4,40})[^\p{L}\p{N}\n]{0,5}$/u);
    if (label) out.push({ canonical, spelling, qualifier: normalized(label[1]!) });
  }
  return out;
}

const topics = (s: string) => routingTerms(s).filter((t) => !isRoutingReference(t));
function example({ records, question }: Training) {
  if (records.length !== 2) return;
  const directions: Instance[] = [];
  for (const [root, other] of [
    [records[0]!, records[1]!],
    [records[1]!, records[0]!],
  ] as const) {
    const names = new Set(topics(root.title));
    const common = topics(question).filter((t) => names.has(t));
    if (common.length < 2) continue;
    const shared = new Set(topics(question).filter((t) => !names.has(t)));
    if (shared.size) directions.push({ root, other, shared });
  }
  return directions.length === 1 ? directions[0] : undefined;
}

function identify(e: Instance) {
  const codes = routingReferences(e.other.title);
  const keys = fields(e.root.body);
  const actual = keys.filter((k) => codes.has(k.canonical));
  if (!keys.length || codes.size !== 1 || actual.length !== 1) return;
  const { qualifier } = actual[0]!;
  if (keys.filter((k) => k.qualifier === qualifier).length !== 1) return;
  return qualifier;
}

/** Stable cues must describe the destination itself and be absent from
 * previously confusing records. Keep text out of the learned program. */
function describe(r: RecordText) {
  const phrases = new Set<string>();
  for (const term of topics(r.title)) phrases.add("title/" + term);
  for (const term of topics(r.body)) phrases.add("text/" + term);
  return phrases;
}

export function corroborate(rule: Rule, other: RecordText) {
  if (!rule.diagnostics?.size) return false;
  const terms = describe(other);
  return [...rule.diagnostics].some((v) => terms.has(v));
}

// A second view of the answer from the language of earlier destinations.
// Require an exact, recurring distinction, or a short, recurring word
// stem across at least two different examples. The numerical shape of
// the identifier is never a vote.
function vocabulary(r: RecordText) {
  const keys = new Set<string>();
  const add = (name: string, s: string) => {
    for (const term of topics(s)) {
      if (/\p{N}/u.test(term)) continue;
      keys.add(name + "=" + term);
      if (term.length >= 6) keys.add(name + "^" + term.slice(0, 5));
    }
  };
  add("title", r.title);
  add("body", r.body);
  return keys;
}

export function paired(rule: Rule, expected: RecordText, alternate: RecordText) {
  if (!rule.against || !rule.favour) return false;
  const a = vocabulary(expected),
    b = vocabulary(alternate);
  const count = (terms: Set<string>, which: Set<string>, minus: Set<string>) =>
    [...terms].filter((t) => which.has(t) && !minus.has(t)).length;

  const first = count(rule.favour, a, b);
  const second = count(rule.against, b, a);
  const contradiction = count(rule.against, a, b) + count(rule.favour, b, a);
  return !contradiction && (first > 0 || second > 0);
}

/** Induce a bounded program with one source, one shared topic, an
 * intent cue and a relation from a cited pair. Training examples are
 * previous completed reads. A conflicting example vetoes a rule even
 * if a majority of the examples still support it. */
export function learn(lessons: Training[]) {
  const examples = lessons.flatMap((row) => {
    const e = example(row);
    if (!e) return [];
    return [
      {
        ...e,
        role: identify(e),
        features: describe(e.other),
        words: vocabulary(e.other),
        tags: new Set(topics(e.root.title)),
      },
    ];
  });
  const proposed = new Map<string, Rule>();
  for (const e of examples)
    if (e.role) {
      for (const title of e.tags)
        for (const cue of e.shared) {
          const key = JSON.stringify([e.root.channel, title, cue, e.role, e.other.channel]);
          const rule = proposed.get(key) ?? {
            channel: e.root.channel,
            target: e.other.channel,
            title,
            cue,
            field: e.role,
            witnesses: new Set<string>(),
          };
          rule.witnesses.add(e.root.id);
          proposed.set(key, rule);
        }
    }
  return Array.from(proposed.values()).filter((rule) => {
    if (rule.witnesses.size < 2) return false;
    const seen = new Set<string>(),
      contrast = new Set<string>();
    for (const t of examples) {
      if (t.root.channel !== rule.channel || !t.tags.has(rule.title)) continue;
      if (t.shared.has(rule.cue)) {
        if (t.role !== rule.field || t.other.channel !== rule.target) return false;
        seen.add(t.other.id);
      } else if (t.role && t.role !== rule.field) contrast.add(t.root.id);
    }
    rule.contrasts = contrast.size;
    if (seen.size < 2 || contrast.size < 1) return false;
    const wrong = new Set<string>();
    const votes = new Map<string, Set<string>>();
    for (const t of examples) {
      if (t.root.channel !== rule.channel || !t.tags.has(rule.title)) continue;
      for (const feature of t.features) {
        if (t.role !== rule.field) wrong.add(feature);
        else {
          const v = votes.get(feature) ?? new Set<string>();
          v.add(t.other.id);
          votes.set(feature, v);
        }
      }
    }

    const anchors = new Map<string, Set<string>>();
    const against = new Map<string, Set<string>>();
    for (const t of examples) {
      if (
        t.root.channel !== rule.channel ||
        !t.tags.has(rule.title) ||
        t.other.channel !== rule.target ||
        !t.role
      )
        continue;
      const tally = t.role === rule.field ? anchors : against;
      for (const feature of t.words) {
        const ids = tally.get(feature) ?? new Set<string>();
        ids.add(t.other.id);
        tally.set(feature, ids);
      }
    }
    function stable(yes: Map<string, Set<string>>, no: Map<string, Set<string>>) {
      return new Set(
        [...yes].flatMap(([term, ids]) => (ids.size >= 2 && !no.has(term) ? [term] : [])),
      );
    }
    const matches = (side: Map<string, Set<string>>) =>
      ["title=", "body="].some((k) => side.has(k + rule.cue));
    rule.aligned = matches(anchors) && !matches(against);
    rule.favour = stable(anchors, against);
    rule.against = stable(against, anchors);
    rule.diagnostics = new Set(
      [...votes].flatMap(([term, v]) => (v.size >= 2 && !wrong.has(term) ? [term] : [])),
    );
    return true;
  });
}

export function predict(rules: Rule[], question: string, root: RecordText) {
  const names = new Set(topics(root.title));
  const cue = topics(question);
  const asked = new Set(cue.filter((t) => !names.has(t)));
  if (cue.filter((t) => names.has(t)).length < 2 || !asked.size) return;
  const issued = new Map<string, { field: Field; target: string; rules: Rule[] }>();
  const options = fields(root.body);
  for (const r of rules) {
    if (
      root.channel !== r.channel ||
      !names.has(r.title) ||
      !asked.has(r.cue) ||
      r.witnesses.has(root.id)
    )
      continue;
    const matched = options.filter((o) => o.qualifier === r.field);
    if (matched.length !== 1) return;
    const key = JSON.stringify([matched[0]!.canonical, r.target]);
    const row = issued.get(key) ?? { field: matched[0]!, target: r.target, rules: [] as Rule[] };
    row.rules.push(r);
    issued.set(key, row);
  }
  return issued.size === 1 ? [...issued.values()][0] : undefined;
}
