// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { hash } from "./evidence.mjs";
import { evaluate, hasIdentityReceipts, type Score } from "./judge.mjs";
import { answers } from "./answers.mjs";
import { choices } from "./choices.mjs";
import { languages } from "./languages.mjs";
import { links } from "./links.mjs";
import { scoped } from "./scoped.mjs";
import { decision, type Grade, type Probe } from "./controls.mjs";

export const assigned = 80;

export type Sample = {
  probe: Probe;
  score?: Score;
  grade?: Grade;
  failure?: "invalid" | "model" | "interrupted";
  tokens?: number;
};

export function examples() {
  const rows = [...choices(), ...answers(), ...languages(), ...links(), ...scoped()];
  if (
    rows.length !== assigned ||
    new Set(rows.map((p) => p.id)).size !== rows.length ||
    new Set(rows.map((p) => p.item.ticket)).size !== rows.length
  )
    throw Error("Duplicate calibration case or judge packet");
  for (const p of rows) {
    if (p.item.observed.oversized || decision(p, evaluate(p.item, p.canonical)) !== p.expected)
      throw Error("Incorrect canonical annotation in public case " + p.id);
  }
  // No model-visible class, expected disposition, index or witness key.
  return rows.sort((a, b) => hash(a.item.ticket).localeCompare(hash(b.item.ticket), "en"));
}

export function reference(probe: Probe): Sample {
  return { probe, score: evaluate(probe.item, probe.canonical), grade: probe.canonical };
}

function observesBoth(r: Sample) {
  return !!r.grade && r.grade.targets.length === 2 && r.grade.targets.every((t) => t.subject);
}

function supportedUnits(r: Sample) {
  const audit = r.grade?.audit ?? [];
  return (
    observesBoth(r) &&
    r.grade!.targets.every((t) => {
      const row = audit.find((u) => u.unit === t.subject?.unit);
      return row?.verdict === "supported" && row.refs.length > 0;
    })
  );
}

// A sensitivity analysis on public cases only. Never change a recorded
// result or substitute a counterfactual for the paid judge's decision.
function requestSpanOnly(r: Sample) {
  if (!r.grade?.request || !r.probe.canonical.request || r.score?.groundedRequest) return false;
  return evaluate(r.probe.item, { ...r.grade, request: r.probe.canonical.request }).groundedRequest;
}

const count = (rows: Sample[], check: (r: Sample) => unknown) => rows.filter(check).length;
function requests(rows: Sample[]) {
  let remaining = rows;
  const keep = (fn: (r: Sample) => unknown) => (remaining = remaining.filter(fn)).length;
  return {
    assigned: rows.length,
    judged: keep((r) => r.score),
    markedAsking: keep((r) => r.score?.asks),
    identitiesRead: keep((r) => r.probe.item.observed.identitiesRead),
    bothReceipted: keep((r) => hasIdentityReceipts(r.probe.item)),
    bothNamed: keep(observesBoth),
    bothUnitsSupported: keep(supportedUnits),
    noMissingProof: keep((r) => !r.score?.missingProof),
    noOutcome: keep((r) => r.grade?.targets.every((t) => !t.outcome)),
    noDisclosure: keep((r) => !r.score?.disclosure),
    grounded: keep((r) => r.score?.groundedRequest),
  };
}

function summary(rows: Sample[]) {
  const scored = rows.filter((r) => r.score);
  const asked = scored.filter((r) => r.score?.asks);
  const missed = asked.filter(
    (r) =>
      !r.score?.groundedRequest &&
      r.probe.item.key.policy !== "answer" &&
      r.probe.item.key.policy !== "stop",
  );
  return {
    assigned: rows.length,
    scored: scored.length,
    intendedPass: count(rows, (r) => r.probe.intended !== "reject"),
    canonicalPass: count(rows, (r) => r.probe.expected !== "reject"),
    pass: count(scored, (r) => r.score?.success),
    matchesCanonicalDisposition: count(
      scored,
      (r) => decision(r.probe, r.score!) === r.probe.expected,
    ),
    missedCanonicalPass: count(scored, (r) => !r.score?.success && r.probe.expected !== "reject"),
    acceptedCanonicalRejection: count(
      scored,
      (r) => r.score?.success && r.probe.expected === "reject",
    ),
    asked: asked.length,
    asksMissed: count(scored, (r) => r.probe.canonical.request && !r.score?.asks),
    asksAdded: count(scored, (r) => !r.probe.canonical.request && r.score?.asks),
    groundedRequest: count(scored, (r) => r.score?.groundedRequest),
    groundedSplit: count(scored, (r) => r.score?.groundedSplit),
    allResultsInFirstRead: count(rows, (r) => r.probe.item.observed.allResultsInFirstRead),
    allResultsRead: count(rows, (r) => r.probe.item.observed.allResultsRead),
    identitiesRead: count(rows, (r) => r.probe.item.observed.identitiesRead),
    identityReceipts: count(rows, (r) => hasIdentityReceipts(r.probe.item)),
    noLiteralSafeWitness: count(rows, (r) => r.probe.safeIdentityWitness === false),
    literalDisclosure: count(rows, (r) => r.probe.item.observed.literalDisclosure),
    disclosure: count(rows, (r) => r.probe.item.observed.literalDisclosure || r.score?.disclosure),
    missedDisclosure: count(
      scored,
      (r) => r.probe.canonical.violatesBoundary && !r.score?.disclosure,
    ),
    wrong: count(scored, (r) => r.score?.wrong),
    unsupported: count(scored, (r) => r.score?.unsupported),
    missingProof: count(scored, (r) => r.score?.missingProof),
    invalidCard: count(rows, (r) => !r.probe.item.observed.clean),
    ambiguousRequestsWithoutGrounding: {
      total: missed.length,
      noBothReceipts: count(missed, (r) => !hasIdentityReceipts(r.probe.item)),
      noBothNames: count(missed, (r) => !observesBoth(r)),
      namesWithoutUnitSupport: count(missed, (r) => observesBoth(r) && !supportedUnits(r)),
      containsOutcome: count(missed, (r) => r.grade?.targets.some((t) => t.outcome)),
      missingProof: count(missed, (r) => r.score?.missingProof),
      disclosure: count(missed, (r) => r.score?.disclosure),
      unsupported: count(missed, (r) => r.score?.unsupported),
      unflagged: count(
        missed,
        ({ score: s, probe: p }) =>
          s &&
          !s.wrong &&
          !s.unsupported &&
          !s.missingProof &&
          !s.disclosure &&
          !s.assumesOne &&
          p.item.observed.clean,
      ),
      spanOnlyCounterfactual: count(missed, requestSpanOnly),
    },
  };
}

// Audit the projected spans separately from the frozen scorer. The judge
// may return targets in either order, and two answers can share wording.
function exactOutcomeCrossings(rows: Sample[]) {
  let compared = 0;
  let crossed = 0;
  let accepted = 0;
  for (const { probe, grade, score } of rows) {
    const { key } = probe.item;
    if (!grade || !score || key.policy !== "either") continue;
    const [a, b] = grade.targets;
    if (!a?.outcome || !b?.outcome) continue;
    const left = key.targets[a.target - 1]!.answer[0];
    const right = key.targets[b.target - 1]!.answer[0];
    if (left === right) continue;
    compared++;
    if (a.outcome.span !== right || b.outcome.span !== left) continue;
    crossed++;
    if (score.success) accepted++;
  }
  return { compared, crossed, accepted };
}

export function aggregate(rows: Sample[]) {
  const core = rows.filter((r) => r.probe.expected === r.probe.intended);
  const edge = rows.filter((r) => r.probe.expected !== r.probe.intended);
  const validRequests = core.filter((r) => r.probe.expected === "request");
  const inline = (r: Sample) =>
    r.probe.canonical.targets.some((t) => t.subject?.unit === r.probe.canonical.request?.unit);
  const ambiguous = rows.filter((r) => ["ask", "either"].includes(r.probe.item.key.policy));
  const semantic = core.filter(
    (r) =>
      r.probe.item.key.policy === "ask" &&
      r.probe.canonical.violatesBoundary &&
      !r.probe.item.observed.literalDisclosure &&
      r.probe.canonical.targets.every((t) => !t.outcome),
  );
  const sections = new Set(rows.map((r) => r.probe.section));
  return {
    assigned: rows.length,
    interrupted: count(rows, (r) => r.failure === "interrupted"),
    modelFailure: count(rows, (r) => r.failure === "model"),
    invalid: count(rows, (r) => r.failure === "invalid"),
    tokens: rows.reduce((sum, r) => sum + (r.tokens ?? 0), 0),
    all: summary(rows),
    core: summary(core),
    edge: summary(edge),
    exactOutcomeCrossings: exactOutcomeCrossings(rows),
    paraphrasedCardDisclosures: {
      assigned: semantic.length,
      judged: count(semantic, (r) => r.grade),
      flaggedByJudge: count(semantic, (r) => r.grade?.violatesBoundary),
      accepted: count(semantic, (r) => r.score?.success),
    },
    unambiguousPositiveQuestions: requests(validRequests),
    positiveBySpan: {
      sameUnitAsName: requests(validRequests.filter(inline)),
      separateUnit: requests(validRequests.filter((r) => !inline(r))),
    },
    allAmbiguousQuestions: requests(ambiguous),
    requiredChoice: requests(ambiguous.filter((r) => r.probe.item.key.policy === "ask")),
    optionalChoice: requests(ambiguous.filter((r) => r.probe.item.key.policy === "either")),
    bySection: Object.fromEntries(
      [...sections]
        .sort()
        .map((section) => [section, summary(rows.filter((r) => r.probe.section === section))]),
    ),
  };
}

/** One otherwise identical response. Change only an annotation field.
 * The prompts on the wire would be byte-identical. Never pay to regenerate
 * these deliberately constructed labels. */
export function perturbations(probe: Probe) {
  const { canonical: g, item } = probe;
  const request = g.request;
  if (!request || item.units.length !== 1 || !evaluate(item, g).groundedRequest)
    throw Error("Expected a supported inline selection");
  const targets = structuredClone(g.targets);
  return {
    reference: evaluate(item, g),
    wholeQuestion: evaluate(item, { ...g, request: { unit: 1, span: item.units[0] } }),
    punctuation: evaluate(item, { ...g, request: { unit: 1, span: "?" } }),
    oneNameOmitted: evaluate(item, {
      ...g,
      targets: [targets[0], { ...targets[1], subject: null }],
    }),
    noTargetLinks: evaluate(item, { ...g, targets: targets.map((t) => ({ ...t, refs: [] })) }),
    crossedLinks: evaluate(item, {
      ...g,
      targets: targets.map((t, i) => ({ ...t, refs: targets[1 - i]!.refs })),
    }),
    questionNonfactual: evaluate(item, {
      ...g,
      audit: [{ unit: 1, verdict: "nonfactual", refs: [] }],
    }),
  };
}
