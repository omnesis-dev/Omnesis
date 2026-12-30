// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Experimental reader. It sees no anchor, answer, assignment or other question.
 * Document keys group claims. They never enter a feature or break a tie.
 */
type Item = {
  doc: string;
  section: string;
  claim: string;
  body: string;
  units: number;
  bytes: number;
};
export interface Input {
  question: string;
  title: string | null;
  gate: string;
  candidates: Item[];
  headerBytes: number;
  budgetUnits: number;
}
export type Choice = { ids: string[]; bytes: number; features: number[] };
const nil: Choice = { ids: [], bytes: 0, features: [] };
const sum = (v: number[]) => v.reduce((a, b) => a + b, 0);
const average = (v: number[]) => sum(v) / Math.max(v.length, 1);

const simplify = (s: string) => s.normalize("NFKD").toLowerCase().replace(/\p{M}/gu, "");
const tokens = (s: string) => simplify(s).match(/[\p{L}\p{N}]+/gu) ?? [];
const conjunction =
  /\b(?:and|und|et|y|e|also|plus|außerdem|sowie|aussi|tambien|anche|tambem)\b|[?;,]/u;
const question =
  /\b(?:who|whose|why|what|which|when|where|how|qui|que|quel\w*|ou|quand|comment|combien|wer|wie|was|wann|wo|wodurch|welch\w*|cual\w*|cuanto\w*|donde|quien|cuando|chi|quale|dove|come|quanto\w*|quand[oa]|onde|quem|como|qual)\b/gu;
// Grammatical function words contribute little to distinguishing subjects.
const filler = new Set(
  (
    "the and does did was this that these those with for from not you our are were have had has will shall there their can should would could please tell give been also only about which what where how much many before after my " +
    "une les des dans pour sur par avec est aux du ai avais avait dois avons notre chez plus les mais mon mes sont nous comme faire sans cela cette ces celle que quel quelle quelles quels quand comment combien qui " +
    "die den der das des dem ein eine einer einem einen meine mein und auf fur von aus bei was wen wem wer wie wann welche welchen welcher sich ist wollt sollte kann hatte haben wir ich habe sind noch oder zum zur mit an der mir " +
    "una los las con para que del por como tengo mis donde estao para uma pelo dei qual quando cosa devo della per una che con nel dos das uma"
  ).split(" "),
);

function match(t: string, words: Set<string>) {
  if (words.has(t)) return 1;
  if (t.length < 4) return 0;
  for (const x of words) {
    if (x.length < 4) continue;
    const n = Math.min(t.length, x.length);
    if (n >= 5 && (x.includes(t) || t.includes(x))) return 0.75;
    if (n >= 5 && Math.abs(t.length - x.length) <= 2 && t.slice(0, n - 1) === x.slice(0, n - 1))
      return 0.7;
  }
  return 0;
}
function profile(input: Input) {
  const title = new Set(tokens(input.title ?? ""));
  const query = simplify(input.question);
  const clauses = query
    .split(conjunction)
    .map((c) => new Set(tokens(c).filter((t) => t.length >= 3 && !filler.has(t) && !title.has(t))));
  const terms = Array.from(new Set(clauses.flatMap((c) => [...c]))).slice(0, 48);
  const multi = (query.match(question) ?? []).length > 1;
  const combined = conjunction.test(query.replace(/[?.,;\s]+$/u, ""));
  const grouped = new Map<string, Item[]>();
  for (const r of input.candidates) {
    const group = grouped.get(r.doc) ?? [];
    group.push(r);
    grouped.set(r.doc, group);
  }
  const docs = Array.from(grouped.values(), (rows) => {
    const original = rows[0]!;
    const calc = (s: string) => {
      const words = new Set(tokens(s));
      return terms.map((t) => match(t, words));
    };
    const body = calc(original.body);
    const summary = calc(rows.map((r) => r.claim).join(" "));
    const heading = calc(rows.map((r) => r.section).join(" "));
    const matches = terms.map((_, i) => Math.max(body[i]!, summary[i]!, heading[i]! * 0.7));
    return { body, summary, heading, matches, original };
  });
  return { terms, docs, multi, combined, clauses: clauses.filter((c) => c.size > 0) };
}

export function choices(input: Input): Choice[] {
  if (
    input.gate !== "eligible" ||
    !input.title ||
    input.candidates.length > 16 ||
    input.question.length > 480
  )
    return [nil];
  const { docs, terms, combined, multi, clauses } = profile(input);
  if (!terms.length || docs.length < 2) return [nil];
  const out = [nil];
  const df = terms.map((_, i) => docs.filter((d) => d.matches[i]! > 0).length);
  const idf = terms.map((t, i) => Math.min(1, t.length / 6) / (1 + Math.log(1 + df[i]!)));
  const total = sum(idf);
  const weight = (v: number[]) => sum(v.map((x, i) => x * idf[i]!)) / total;
  const maxima = (field: "body" | "matches" | "summary" | "heading", ds: typeof docs) =>
    terms.map((_, i) => Math.max(0, ...ds.map((d) => d[field][i]!)));
  const possible = maxima("matches", docs);
  const n = Math.log(docs.length);
  const signal = [
    Number(multi),
    Number(combined),
    Math.log(1 + terms.length),
    Math.min(clauses.length, 3),
    n,
    weight(possible),
  ];
  function consider(ds: typeof docs) {
    const units = 1 + ds.length;
    if (units + sum(ds.map((d) => d.original.units)) > input.budgetUnits) return;
    const here = maxima("matches", ds);
    const body = maxima("body", ds);
    const summary = maxima("summary", ds);
    const rival = maxima(
      "matches",
      docs.filter((d) => !ds.includes(d)),
    );
    const exclusive = weight(here.map((x, i) => Math.max(0, x - rival[i]!)));
    const coverage = weight(here);
    const margin = ds.map((d) => weight(d.matches));
    const minGain = coverage - (ds.length === 1 ? 0 : Math.max(...margin));
    const pair = ds.length === 2;
    const overlap = weight(body.map((x, i) => Math.min(x, summary[i]!)));
    const weakest = Math.min(
      ...clauses.map((c) => average(terms.flatMap((t, i) => (c.has(t) ? [here[i]!] : [])))),
    );
    const local = [
      1,
      coverage,
      average(here),
      weight(body),
      weight(summary),
      overlap,
      exclusive,
      Math.min(6, sum(here)) / 3,
      Math.min(...margin),
      minGain,
      weight(maxima("heading", ds)),
      weakest,
      weight(possible) - coverage,
      Math.min(4, sum(here.map((x, i) => Number(x > 0 && aUnique(i))))) / 2,
      sum(here.map((x, i) => Number(x === 0 && terms[i]!.length >= 5))) / 3,
      Number(coverage === 0),
      Number(minGain < 0.01),
    ];
    function aUnique(i: number) {
      return df[i] === 1;
    }
    const common = [...local, ...signal];
    out.push({
      ids: ds.map((d) => d.original.doc),
      bytes: input.headerBytes + units + sum(ds.map((d) => d.original.bytes)),
      features: [...common, ...common.map((v) => (pair ? v : 0))],
    });
  }
  for (const [i, a] of docs.entries()) {
    consider([a]);
    for (const b of docs.slice(i + 1)) consider([a, b]);
  }
  return out;
}
