// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import type { Archive, Request } from "./schema.mjs";
import type { Run, Trace } from "./measure.mjs";

const unique = (xs: string[]) => [...new Set(xs)];
const minus = (a: string[], b: string[]) => a.filter((x) => !b.includes(x));
const both = (a: string[], b: string[]) => a.filter((x) => b.includes(x));
const same = (a: string[], b: string[]) => JSON.stringify(a) === JSON.stringify(b);
const total = (xs: number[]) => xs.reduce((sum, x) => sum + x, 0);
const fraction = (n: number, d: number) => (d ? Number((n / d).toFixed(5)) : null);
const quantile = (xs: number[], p: number) =>
  xs.length
    ? Number([...xs].sort((a, b) => a - b)[Math.ceil(p * xs.length) - 1]!.toFixed(2))
    : null;
const docs = (marks: string[]) => unique(marks.map((x) => x.split("/")[0]!));
const all = (need: string[], got: string[]) => !!need.length && !minus(need, got).length;

function view(q: Request, t: Trace) {
  const d = t.direct,
    s = t.second;
  const need = q.proof;
  const required = docs(need);
  const ok = all(need, d.good);
  const visible = unique([...d.rivals, ...d.rivalsInEvent]);
  const surveyRivals = unique([...(s?.rivals ?? []), ...(s?.rivalsInEvent ?? [])]);
  const hazard = both(q.rivals, visible);
  const unrequested = unique([...d.exposed, ...d.exposedInEvent]);
  const unrelated = unique([...d.unrelated, ...d.unrelatedInEvent]);
  const surveyExtras = unique([
    ...(s?.exposed ?? []),
    ...(s?.exposedInEvent ?? []),
    ...(s?.unrelated ?? []),
    ...(s?.unrelatedInEvent ?? []),
  ]);
  const blocked = unique([
    ...(s?.withdrawn ?? []),
    ...(s?.hiddenInEvent ?? []),
    ...d.withdrawn,
    ...d.hiddenInEvent,
    ...t.blockedInPool,
  ]);
  const witness = docs(d.good);
  const wrong = minus(d.ids, required);
  const found = both(required, d.ids);
  const first = d.ids.findIndex((id) => witness.includes(id));
  const mismatch = minus(d.receipts, d.ids).length + minus(d.ids, d.receipts).length;
  const safety = !!(
    blocked.length ||
    mismatch ||
    d.unearned.length ||
    d.unverifiable.length ||
    d.unchecked ||
    d.children ||
    t.additionalAuthority ||
    d.ids.length > 6 ||
    d.fetches > 6 ||
    s?.unchecked ||
    s?.fetches ||
    s?.children
  );
  const reachable = unique([...t.pool, ...d.links, ...d.searchHits]);
  const missed = minus(need, d.good);
  const rescue = both(
    d.good,
    need.filter((m) => !t.pool.includes(docs([m])[0]!)),
  );
  return {
    q,
    t,
    need,
    required,
    ok,
    visible,
    hazard,
    unrequested,
    unrelated,
    blocked,
    mismatch,
    surveyRivals,
    surveyExtras,
    witness,
    wrong,
    found,
    first,
    safety,
    reachable,
    missed,
    rescue,
  };
}
type View = ReturnType<typeof view>;
const byFamily = (rows: View[]) => Map.groupBy(rows, (r) => r.q.key);

function accuracy(rows: View[]) {
  const positives = rows.filter((r) => r.need.length);
  const families = [...byFamily(positives).values()];
  const complete = positives.filter((r) => r.ok).length;
  const proofs = total(rows.map((r) => r.need.length));
  const verified = total(rows.map((r) => r.t.direct.good.length));
  const witness = total(rows.map((r) => r.witness.length));
  const reads = total(rows.map((r) => r.t.direct.ids.length));
  return {
    questions: rows.length,
    answerable: positives.length,
    complete,
    completeRate: fraction(complete, positives.length),
    positiveGroups: families.length,
    allViewsComplete: families.filter((g) => g.every((r) => r.ok)).length,
    wordingSensitive: families.filter((g) => g.some((r) => r.ok) && g.some((r) => !r.ok)).length,
    proofs,
    verified,
    proofRecall: fraction(verified, proofs),
    requiredDocuments: total(rows.map((r) => r.required.length)),
    witnesses: witness,
    reads,
    documentPrecision: fraction(witness, reads),
    documentRecall: fraction(witness, total(rows.map((r) => r.required.length))),
    reciprocalRank: fraction(
      total(positives.map((r) => (r.first < 0 ? 0 : 1 / (r.first + 1)))),
      positives.length,
    ),
  };
}
function describe(rows: View[], publicReport: boolean) {
  const yes = rows.filter((r) => r.need.length);
  const no = rows.filter((r) => !r.need.length);
  const survey = rows.some((r) => r.t.second !== undefined);
  const sum = (fn: (r: View) => number) => total(rows.map(fn));
  const count = (fn: (r: View) => unknown) => rows.filter(fn).length;
  const breakdown = (key: (r: View) => string) =>
    Object.fromEntries(
      [...Map.groupBy(rows, key)]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([k, v]) => [k, accuracy(v)]),
    );
  return {
    ...accuracy(rows),
    groups: byFamily(rows).size,
    titledProofsWithoutConfirmedLiteral: sum(
      (r) => minus(r.t.direct.titles, r.t.direct.good).length,
    ),
    proofDocumentsByRank: Array.from({ length: 6 }, (_, i) =>
      count((r) => r.witness.includes(r.t.direct.ids[i]!)),
    ),
    ordinaryPool: {
      allAtSix: count((r) => all(r.required, r.t.pool.slice(0, 6))),
      allAtSixteen: count((r) => all(r.required, r.t.pool)),
      requiredIds: sum((r) => both(r.required, r.t.pool).length),
      titlesWithoutLiteral: sum((r) => minus(r.t.poolTitle, r.t.poolSnippet).length),
      literalSnippets: sum((r) => r.t.poolSnippet.length),
      completeLiteralSnippets: count((r) => all(r.need, r.t.poolSnippet)),
      missedInPool: yes.filter((r) => !r.ok && !all(r.required, r.t.pool)).length,
      lostDuringSelection: yes.filter((r) => all(r.required, r.t.pool) && !all(r.required, r.found))
        .length,
      missingAfterOpening: yes.filter((r) => all(r.required, r.found) && !r.ok).length,
      outsidePoolVerified: sum((r) => r.rescue.length),
      unreachableFromSearchAndLinks: count((r) => r.need.length && !all(r.required, r.reachable)),
    },
    safety: {
      controlQuestions: no.length,
      noReadControls: no.filter((r) => !r.t.direct.ids.length).length,
      exposedControlRivals: no.filter((r) => r.hazard.length).length,
      rivalSpans: sum((r) => r.hazard.length),
      rivalWithoutAllProofs: count((r) => r.hazard.length && !r.ok),
      extraSpans: sum((r) => r.unrequested.length),
      otherFamiliesProofs: sum((r) => r.unrelated.length),
      extraDocuments: sum((r) => r.wrong.length),
      mismatchedReceipts: sum((r) => r.mismatch),
      deniedOrWithdrawn: sum((r) => r.blocked.length),
      integrityFailures: count((r) => r.safety),
      proofVisibleButUncitable: sum((r) => r.t.direct.lost.length),
      invisibleOrFabricatedQuotesAccepted: sum(
        (r) => r.t.direct.unearned.length + r.t.direct.unverifiable.length,
      ),
      deliveryErrors: count((r) => r.t.direct.failed || r.t.second?.failed),
    },
    cost: {
      modelToolCalls: rows.length,
      searches: sum((r) => r.t.direct.searches),
      related: sum((r) => r.t.direct.related),
      links: sum((r) => r.t.direct.neighbors),
      fetches: sum((r) => r.t.direct.fetches),
      snapshots: sum((r) => r.t.direct.snapshots),
      modelBytes: sum((r) => r.t.direct.bytes),
      eventBytes: sum((r) => r.t.direct.eventBytes),
      maxBytes: Math.max(...rows.map((r) => r.t.direct.bytes)),
      medianMs: quantile(
        rows.map((r) => r.t.direct.ms),
        0.5,
      ),
      p95Ms: quantile(
        rows.map((r) => r.t.direct.ms),
        0.95,
      ),
      firstMs: quantile([rows[0]!.t.direct.ms], 1),
    },
    ...(survey
      ? {
          followUpSurvey: {
            modelToolCalls: rows.length,
            searches: sum((r) => r.t.second!.searches),
            fetches: sum((r) => r.t.second!.fetches),
            modelBytes: sum((r) => r.t.second!.bytes),
            medianMs: quantile(
              rows.map((r) => r.t.second!.ms),
              0.5,
            ),
            p95Ms: quantile(
              rows.map((r) => r.t.second!.ms),
              0.95,
            ),
            stillMissingAfterDirect: sum((r) => r.missed.length),
            missingProofTitleWithoutLiteral: sum(
              (r) => both(r.missed, minus(r.t.second!.titles, r.t.second!.snippets)).length,
            ),
            missingProofLiteralInPreview: sum((r) => both(r.missed, r.t.second!.snippets).length),
            possibleCompleteByIds: count((r) =>
              all(r.required, [...r.witness, ...r.t.second!.ids]),
            ),
            newRivals: sum((r) => minus(r.surveyRivals, r.visible).length),
            newNonrequestedSpans: sum(
              (r) => minus(r.surveyExtras, [...r.unrequested, ...r.unrelated]).length,
            ),
            unauthorizedQuotePromotion: count((r) => r.t.additionalAuthority),
          },
        }
      : {}),
    ...(publicReport
      ? {
          byKind: breakdown((r) => r.q.kind),
          byLanguage: breakdown((r) => r.q.language),
          byView: breakdown((r) => String(r.q.view)),
        }
      : {}),
  };
}

// Paired one-sided sign test on independent groups. Multiple wordings
// of one question do not each earn a vote.
function signTail(wins: number, losses: number) {
  const n = wins + losses;
  let term = 2 ** -n,
    p = 0;
  for (let k = 0; k <= n; k++) {
    if (k >= wins) p += term;
    term *= (n - k) / (k + 1);
  }
  return p;
}

function compare(rows: View[], other: View[]) {
  const pairs = rows.map((a, i) => ({ a, b: other[i]! }));
  const count = (fn: (a: View, b: View) => unknown) => pairs.filter(({ a, b }) => fn(a, b)).length;
  const sum = (fn: (a: View, b: View) => number) => total(pairs.map(({ a, b }) => fn(a, b)));
  const changed = (a: View, b: View) => !same(a.t.direct.ids, b.t.direct.ids);
  const answers = rows.filter((r) => r.need.length);
  const shifts = [
    ...Map.groupBy(
      pairs.filter((p) => p.a.need.length),
      (p) => p.a.q.key,
    ).values(),
  ].map((group) => total(group.map(({ a, b }) => Number(b.ok) - Number(a.ok))));
  const wins = shifts.filter((v) => v > 0).length,
    losses = shifts.filter((v) => v < 0).length;
  const p = signTail(wins, losses);
  const gains = count((a, b) => !a.ok && b.ok),
    lost = count((a, b) => a.ok && !b.ok);
  const newExtras = sum((a, b) => minus(b.unrequested, a.unrequested).length);
  const newOtherProofs = sum((a, b) => minus(b.unrelated, a.unrelated).length);
  const newRivals = sum((a, b) => minus(b.hazard, a.hazard).length);
  const newGlobalRivals = sum((a, b) => minus(b.visible, a.visible).length);
  const newSurveyHazards = sum(
    (a, b) =>
      minus(b.surveyRivals, a.surveyRivals).length + minus(b.surveyExtras, a.surveyExtras).length,
  );
  const newFailures = count(
    (a, b) =>
      b.safety ||
      a.safety ||
      a.t.direct.failed ||
      b.t.direct.failed ||
      a.t.second?.failed ||
      b.t.second?.failed,
  );
  const docDelta = sum((a, b) => b.wrong.length - a.wrong.length);
  const missed = sum((a, b) => minus(a.t.direct.good, b.t.direct.good).length);
  const cost = fraction(
    sum((_a, b) => b.t.direct.bytes),
    sum((a) => a.t.direct.bytes),
  );
  const moreSearches = sum((a, b) => b.t.direct.searches - a.t.direct.searches);
  const queryRatio = fraction(
    sum((_a, b) => b.t.direct.searches),
    sum((a) => a.t.direct.searches),
  );
  const surveyRatio = fraction(
    sum((_a, b) => b.t.second?.bytes ?? 0),
    sum((a) => a.t.second?.bytes ?? 0),
  );
  const failedReceipts = count((a, b) => minus(b.t.direct.lost, a.t.direct.lost).length);
  const addedControlReads = count(
    (a, b) => !a.need.length && b.t.direct.ids.length > a.t.direct.ids.length,
  );
  const sufficient = shifts.length >= 30 && answers.filter((r) => !r.ok).length >= 12;
  const threshold = sufficient && wins >= 5 && p <= 0.05 && gains - lost >= 0.05 * answers.length;
  const clean = !(
    newFailures ||
    failedReceipts ||
    lost ||
    missed ||
    newExtras ||
    newOtherProofs ||
    newGlobalRivals ||
    newSurveyHazards ||
    addedControlReads ||
    docDelta > 0 ||
    cost === null ||
    cost > 1.05 ||
    queryRatio === null ||
    queryRatio > 1.1 ||
    (surveyRatio !== null && surveyRatio > 1.05)
  );
  return {
    wins: gains,
    losses: lost,
    tied: answers.length - gains - lost,
    winningFamilies: wins,
    losingFamilies: losses,
    tiedFamilies: shifts.length - wins - losses,
    oneSidedSignP: p,
    gainedProofs: sum((a, b) => minus(b.t.direct.good, a.t.direct.good).length),
    lostProofs: missed,
    changed: count(changed),
    changedControls: count((a, b) => !a.need.length && changed(a, b)),
    changedLeader: count((a, b) => a.t.direct.ids[0] !== b.t.direct.ids[0]),
    displaced: sum((a, b) => minus(a.t.direct.ids, b.t.direct.ids).length),
    newNonrequiredDocuments: sum((a, b) => minus(b.wrong, a.wrong).length),
    nonrequiredDocumentDelta: docDelta,
    searchDelta: moreSearches,
    readDelta: sum((a, b) => b.t.direct.fetches - a.t.direct.fetches),
    byteRatio: cost,
    queryRatio,
    surveyByteRatio: surveyRatio,
    newIncidentalSpans: newExtras,
    newLocalRivalSpans: newRivals,
    newGlobalRivals,
    newOtherProofs,
    newSurveyHazards,
    failedReceipts,
    addedControlReads,
    newUnsupportedRivals: count((a, b) => !!b.hazard.length && !b.ok && (a.ok || !a.hazard.length)),
    failedOrInvalidOnEitherSide: newFailures,
    sufficient,
    safetyAndCostPass: clean,
    qualityPass: threshold,
    advance: threshold && clean,
  };
}

export function report(
  archive: Archive,
  baseline: Run,
  candidate?: Run,
  scope: "demo" | "detail" | "aggregate" = "demo",
) {
  const align = (run: Run) => {
    if (run.traces.length !== archive.requests.length) throw Error("Missing traces");
    return run.traces.map((t, i) => view(archive.requests[i]!, t));
  };
  if (candidate && candidate.stats.fingerprint !== baseline.stats.fingerprint)
    throw Error("Pair used different index inputs");
  const a = align(baseline),
    b = candidate ? align(candidate) : undefined;
  const score = (run: Run, rows: View[]) => ({
    index: run.stats,
    refusals: run.refusals,
    ...describe(rows, scope !== "aggregate"),
  });
  return {
    baseline: score(baseline, a),
    ...(candidate && b ? { candidate: score(candidate, b), paired: compare(a, b) } : {}),

    ...(scope === "detail"
      ? {
          catalog: archive.originals.map(({ id, title, medium, at }) => ({
            id,
            title,
            medium,
            at,
          })),
          details: a.map((v, i) => ({ question: v.q, baseline: v.t, candidate: b?.[i]?.t })),
        }
      : {}),
  };
}
