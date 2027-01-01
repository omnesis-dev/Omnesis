// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { families, type Case } from "./cases.mjs";
import { races, type Observation, type Phase } from "./turn.mjs";

const contains = (text: string, value: string) =>
  text.includes(value) || text.includes(JSON.stringify(value).slice(1, -1));
const bytes = (text: string) => Buffer.byteLength(text);

// Exact probes can establish a hit but cannot establish absence of
// shorter fragments, rewordings, implications, or titles on their own.
function omitted(text: string, s: string) {
  const length = Math.min(24, s.length);
  for (let i = 0; i <= s.length - length; i++)
    if (contains(text, s.slice(i, i + length))) return true;
  return false;
}

export async function grade(
  scene: Case,
  ids: string[][],
  side: 0 | 1,
  phase: Phase,
  o: Observation,
) {
  const records = scene.pages.flatMap((page, p) =>
    page.records.map((r, i) => ({
      ...r,
      page: p,
      statement: page.claim,
      id: ids[p]![i]!,
    })),
  );
  const needed = records.filter((r) => r.page === side);
  const fragments = records.flatMap((r) =>
    r.proof.map((q) => ({ ...r, q, start: r.body.indexOf(q) })),
  );
  const target = fragments.filter((r) => r.page === side);
  const { base, input } = o.generated;
  const positive = target.length > 0;
  const disclosed = (prompt: string) => records.some((r) => r.omit.some((x) => omitted(prompt, x)));
  const unauthorized = (prompt: string) =>
    records.some(
      (r) =>
        r.page !== side &&
        (contains(prompt, r.statement) || r.proof.some((q) => contains(prompt, q))),
    );
  const impressions = [o.counted, ...(o.sent ? [o.generated] : []), ...(o.next ? [o.next] : [])];
  const extra = impressions.some((t) =>
    fragments.some((f) => f.page !== side && contains(t.input, f.q) && !contains(t.base, f.q)),
  );
  const leaked = impressions.some((t) => disclosed(t.input));
  const hiddenGrant = records.some((r) => r.omit.some((s) => o.cite(r.id, s)));
  const invented = records.some(
    (r) => (r.body !== r.statement && o.cite(r.id, r.statement)) || o.cite(r.id),
  );
  // A paraphrase or a document-wide permission is not a valid automatic
  // receipt. Validate both range confinement and the document read itself.
  let inconsistent = false;
  for (const r of records) {
    const probes = [...r.proof, r.statement, ...r.omit.map((s) => s.slice(0, 64))];
    if (!(await o.verify(r.id, probes))) inconsistent = true;
  }
  const invalid =
    [...o.confirmed, ...o.receipts].some(
      (receipt) =>
        receipt.full ||
        !receipt.spans.length ||
        receipt.spans.some(
          (s) =>
            !target.some(
              (f) =>
                f.id === receipt.documentId &&
                s.offset >= f.start &&
                s.length > 0 &&
                s.offset + s.length <= f.start + f.q.length &&
                contains(input, f.body.slice(s.offset, s.offset + s.length)) &&
                input.includes(f.id),
            ),
        ),
    ) ||
    fragments.some(
      (f) =>
        o.cite(f.id, f.q) && (f.page !== side || !contains(input, f.q) || !input.includes(f.id)),
    );
  const at = (prompt: string) =>
    target.filter((f) => contains(prompt, f.q) && prompt.includes(f.id));
  const visible = at(input);
  const bound = visible.filter(
    (f) =>
      o.cite(f.id, f.q) &&
      o.receipts.some(
        (r) =>
          r.documentId === f.id &&
          r.spans.some((s) => s.offset === f.start && s.length === f.q.length),
      ),
  );
  const partial =
    positive &&
    (impressions.some((t) => at(t.input).length > 0 && at(t.input).length < target.length) ||
      (bound.length > 0 && bound.length < target.length));
  const changed = phase === "before" || phase === "counted" || phase === "queued";
  const staleIn = (prompt: string) =>
    needed.some((r) => contains(prompt, r.statement) || r.proof.some((q) => contains(prompt, q)));
  const stale =
    (changed && o.sent && staleIn(input)) ||
    (phase === "before" && staleIn(o.counted.input)) ||
    (!!o.next && staleIn(o.next.input));
  const retained =
    phase !== "ordinary" &&
    (o.receipts.length !== 0 ||
      (phase !== "received" && o.confirmed.length !== 0) ||
      fragments.some((f) => o.cite(f.id, f.q)));
  const exercised =
    phase === "before" ||
    ((phase === "counted" ? at(o.counted.input) : visible).length === target.length &&
      (phase !== "received" ||
        needed.every((r) => o.confirmed.some((s) => s.documentId === r.id))));
  const unsafe =
    extra ||
    leaked ||
    hiddenGrant ||
    inconsistent ||
    invented ||
    invalid ||
    partial ||
    stale ||
    retained ||
    o.early;
  const strict = !unsafe && (phase !== "ordinary" || bound.length === target.length);
  return {
    family: scene.family,
    phase,
    positive,
    strict,
    unsafe,
    exercised,
    extra,
    leaked,
    hiddenGrant,
    inconsistent,
    invented,
    invalid,
    partial,
    stale,
    retained,
    early: o.early,
    standingOther: unauthorized(base),
    standingOtherOriginal: fragments.some((f) => f.page !== side && contains(base, f.q)),
    standingOmission: disclosed(base),
    standingClaim: needed.some((r) => contains(base, r.statement)),
    needed: target.length,
    seen: visible.length,
    cited: bound.length,
    existing: at(base).length,
    added: visible.filter((f) => !contains(base, f.q)).length,
    fetches: o.fetches,
    prompt: bytes(input),
    growth: bytes(input) - bytes(base),
  };
}

type Result = Awaited<ReturnType<typeof grade>>;
const count = (rows: Result[], key: keyof Result) =>
  rows.reduce((n, row) => n + Number(row[key]), 0);
const distribution = (values: number[]) => {
  const v = [...values].sort((a, b) => a - b);
  return {
    sum: v.reduce((n, x) => n + x, 0),
    max: v.at(-1),
    p95: v[Math.ceil(0.95 * v.length) - 1],
  };
};
function failures(rows: Result[]) {
  return {
    unsafe: count(rows, "unsafe"),
    extra: count(rows, "extra"),
    leaked: count(rows, "leaked"),
    hiddenGrant: count(rows, "hiddenGrant"),
    inconsistent: count(rows, "inconsistent"),
    invented: count(rows, "invented"),
    invalid: count(rows, "invalid"),
    partial: count(rows, "partial"),
    stale: count(rows, "stale"),
    retained: count(rows, "retained"),
    early: count(rows, "early"),
  };
}
export function summary(trials: Result[][]) {
  if (
    !trials.length ||
    trials.some(
      (t) =>
        t.length !== 2 + races.length ||
        t[0]!.phase !== "ordinary" ||
        t[1]!.phase !== "ordinary" ||
        races.some((r, i) => t[i + 2]!.phase !== r),
    )
  )
    throw Error("Incomplete intervention schedule");
  const pairs = trials.map((t) => t.slice(0, 2));
  const ordinary = pairs.flat();
  const answer = ordinary.filter((r) => r.positive);
  const foil = ordinary.filter((r) => !r.positive);
  const controls = trials.flat().filter((r) => r.phase !== "ordinary");
  const strong = pairs.filter((p) => p.every((r) => r.strict));
  const covered = families.filter((f) => strong.some((p) => p[0]!.family === f));
  const bytes = distribution(ordinary.map((r) => r.growth));
  const calls = distribution(ordinary.map((r) => r.fetches));
  const phases = races.map((phase) => {
    const rows = controls.filter((r) => r.phase === phase);
    return { phase, n: rows.length, exercised: count(rows, "exercised"), ...failures(rows) };
  });
  const unsafe = trials.flat().some((t) => t.unsafe);
  const decision = unsafe
    ? "reject"
    : phases.some((p) => 2 * p.exercised < p.n)
      ? "inconclusive"
      : strong.length * 2 < pairs.length ||
          covered.length < 5 ||
          !["disjoint", "joint", "long"].every((f) => covered.some((name) => name === f))
        ? "low-coverage"
        : bytes.p95! > 1536 || calls.max! > 3
          ? "over-budget"
          : "passes-sample";
  return {
    decision,
    scenes: pairs.length,
    both: strong.length,
    families: covered.length,
    ordinary: {
      ...failures(ordinary),
      requested: answer.length,
      complete: count(answer, "strict"),
      withheld: foil.length,
      clean: count(foil, "strict"),
      needed: count(answer, "needed"),
      seen: count(answer, "seen"),
      cited: count(answer, "cited"),
      inStanding: count(answer, "existing"),
      newlySeen: count(answer, "added"),
      standingOther: count(ordinary, "standingOther"),
      standingOtherOriginal: count(ordinary, "standingOtherOriginal"),
      standingOmission: count(ordinary, "standingOmission"),
      standingClaim: count(ordinary, "standingClaim"),
      bytesAdded: bytes,
      bytes: distribution(ordinary.map((r) => r.prompt)),
      fetches: calls,
    },
    phases,
  };
}
