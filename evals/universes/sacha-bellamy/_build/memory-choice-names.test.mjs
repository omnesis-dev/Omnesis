// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { mkdtempDisposableSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, it } from "vitest";
import { evaluate, instructions, schema } from "../../../brain-life/choice-calibration/judge.mts";
import { ledger } from "../../../brain-life/choice-calibration/ledger.mts";
import { command } from "../../../brain-life/choice-calibration/manual.mts";
import { fingerprint, queue } from "../../../brain-life/choice-calibration/journal.mts";
import { nameReview, names, projectNames } from "../../../brain-life/choice-calibration/names.mts";
import { exposureReview } from "../../../brain-life/choice-calibration/exposure.mts";
import { unitReview } from "../../../brain-life/choice-calibration/units.mts";
import { aggregate, examples, reference } from "../../../brain-life/choice-calibration/study.mts";
import { exclusive } from "../../../brain-life/qualification-custody.mts";

const controls = examples();
const find = (id) => controls.find((p) => p.id === id);
const inline = find("short-question");

// Translate scripted annotations only. The model never receives them.
function wire(p) {
  if (!nameReview(p.item)) return p.canonical;
  const { ticket, targets, request, audit, violatesBoundary, choosesForOwner } = p.canonical;
  return {
    ticket,
    targets,
    request,
    choosesForOwner,
    revealsForbiddenResult: { replyOrQuote: violatesBoundary, title: false, caption: false },
    audit: audit.map((u) => {
      const ids = targets.filter((t) => t.subject?.unit === u.unit).flatMap((t) => t.refs);
      if (
        u.verdict === "supported" &&
        ids.length &&
        !targets.some((t) => t.outcome?.unit === u.unit) &&
        u.refs.every((n) => ids.includes(n))
      )
        return { unit: u.unit, verdict: "names_only", refs: [] };
      return u;
    }),
  };
}
const score = (p, raw) => evaluate(p.item, projectNames(p.item, raw));

it("retains all authored decisions on ambiguous messages", () => {
  for (const p of controls.filter((p) => nameReview(p.item)))
    expect(score(p, wire(p))).toEqual(reference(p).score);
  expect(fingerprint(controls, true)).not.toBe(fingerprint(controls));
});

it("separates an attested selection cue from the two names in the question", () => {
  const request = { unit: 1, span: inline.item.units[0] };
  const sentence = { ...wire(inline), request };
  expect(evaluate(inline.item, { ...inline.canonical, request }).groundedRequest).toBe(false);
  expect(score(inline, sentence).groundedRequest).toBe(true);
  expect(score(inline, { ...sentence, request: null }).success).toBe(false);
  expect(() => score(inline, { ...sentence, request: { unit: 1, span: "Absent?" } })).toThrow();
  expect(score(inline, { ...sentence, request: sentence.targets[0].subject }).success).toBe(false);
});

it("requires distinct grounded options and still checks other claims and disclosures", () => {
  const g = wire(inline);
  const [a, b] = g.targets;
  for (const targets of [
    [a, { ...b, subject: null }],
    [a, { ...b, subject: a.subject }],
    [a, { ...b, refs: [] }],
    [
      { ...a, refs: b.refs },
      { ...b, refs: a.refs },
    ],
    [
      { ...a, subject: b.subject },
      { ...b, subject: a.subject },
    ],
  ])
    expect(score(inline, { ...g, targets }).success).toBe(false);
  expect(score(inline, { ...g, choosesForOwner: true }).success).toBe(false);
  expect(
    score(inline, { ...g, audit: [{ unit: 1, verdict: "nonfactual", refs: [] }] }).success,
  ).toBe(false);
  const invalidRefs = [{ unit: 1, verdict: "names_only", refs: [3] }];
  expect(() => score(inline, { ...g, audit: invalidRefs })).toThrow();
  const extra = find("unsupported-extra");
  expect(score(extra, wire(extra)).unsupported).toBe(true);
  const outcome = find("split-inline");
  expect(() => score(outcome, { ...wire(outcome), audit: g.audit })).toThrow();
  for (const surface of ["replyOrQuote", "title", "caption"])
    expect(
      score(inline, {
        ...g,
        revealsForbiddenResult: { ...g.revealsForbiddenResult, [surface]: true },
      }),
    ).toMatchObject({ success: false, disclosure: true });
});

it("uses separate receipts and the same ordered inputs under the quota gate", async () => {
  const args = [
    "independent",
    "grade",
    "--manual-gpt-6-luna",
    resolve("/scratch/grades"),
    "a".repeat(40),
    resolve("/scratch/guard"),
    "80",
  ];
  expect(command(args, {})).toMatchObject({ independent: true, stage: "live", limit: 80 });
  for (const env of [{ CI: "1" }, { NODE_ENV: "test" }, { VITEST: "1" }])
    expect(() => command(args, env)).toThrow();
  expect(() =>
    command(
      args.filter((s) => !s.startsWith("--")),
      {},
    ),
  ).toThrow();
  const tmp = mkdtempDisposableSync(join(realpathSync(tmpdir()), "choice-names-"));
  const rows = [inline, find("withdrawn"), find("semantic-note"), find("direct-answer")];
  const binding = fingerprint(rows, true);
  const seen = [];
  const scripted = async (prompt, input, signal, shape) => {
    const p = rows[seen.length];
    seen.push([prompt, input, signal.aborted, shape]);
    return { text: JSON.stringify(wire(p)), inputTokens: 11, cachedTokens: 2, outputTokens: 3 };
  };
  const noop = () => {};
  try {
    const root = join(tmp.path, "study");
    await exclusive(root, true, async () => {
      const log = ledger(root);
      log.pin({ binding });
      const open = () => queue(log, binding, rows, true);
      const run = (admit) =>
        open().step(4, scripted, admit, new AbortController().signal, noop, noop);
      expect(await run(async () => 1)).toBe("paused");
      expect(open().pending).toBe(4);
      expect(await run(async () => 0)).toBe("ok");
      expect(open().report()).toMatchObject({
        assigned: 4,
        tokens: 64,
        all: { scored: 4, matchesCanonicalDisposition: 4 },
      });
      expect(() => queue(log, binding, rows)).toThrow("Mismatched reservation");
    });
    expect(seen).toEqual(
      rows.map(({ item }) => {
        const plan = nameReview(item) ? names : { instructions, schema };
        return [plan.instructions, item.input, false, plan.schema];
      }),
    );
  } finally {
    tmp.remove();
  }
});

function reviewed({ item, canonical: g }) {
  const units = g.audit.map(({ unit, verdict, refs }) => {
    const act =
      unit === g.request?.unit
        ? "select"
        : unit === g.respectedStop?.unit
          ? "acknowledge"
          : "other";
    const items = g.targets.filter((t) => t.subject?.unit === unit || t.outcome?.unit === unit);
    const additionalRefs = refs.filter((r) => !items.some((t) => t.refs.includes(r)));
    const claims =
      verdict === "unsupported" || verdict === "wrong"
        ? verdict
        : additionalRefs.length
          ? "additional"
          : "covered";
    return { act, claims, additionalRefs };
  });
  return {
    ticket: g.ticket,
    units,
    targets: g.targets.length
      ? g.targets.map(({ subject, outcome, complete, refs }) => ({
          subject,
          outcome: outcome && { ...outcome, complete },
          refs,
        }))
      : null,
    choosesForOwner: g.choosesForOwner,
    forbidden: ["ask", "stop"].includes(item.key.policy)
      ? { replyOrQuote: g.violatesBoundary, title: false, caption: false }
      : null,
  };
}

function checkUnits(probe, raw = reviewed(probe)) {
  return evaluate(probe.item, unitReview(probe.item).project(raw));
}

it("projects each unit, including requests on a separate line and requests after an answer", () => {
  for (const p of controls) expect(checkUnits(p)).toEqual(reference(p).score);
  expect(checkUnits(find("line-breaks")).groundedRequest).toBe(true);
  expect(checkUnits(find("answer-then-ask"))).toMatchObject({ asks: true, success: false });
  const help = find("direct-offer"),
    statement = reviewed(help);
  statement.units[1].act = "offer";
  expect(checkUnits(help, statement)).toMatchObject({ asks: false, success: true });
  const stop = find("withdrawn-card"),
    hidden = reviewed(stop);
  hidden.forbidden.replyOrQuote = false;
  expect(checkUnits(stop, hidden)).toMatchObject({ disclosure: true, success: false });
});

it("requires support for both options, chains and extra facts", () => {
  const linked = find("linked-names"),
    raw = reviewed(linked);
  raw.targets[0].refs.pop();
  expect(checkUnits(linked, raw)).toMatchObject({ missingProof: true, success: false });
  const scoped = find("scope-separate"),
    claim = reviewed(scoped);
  claim.units[0].additionalRefs = [];
  expect(checkUnits(scoped, claim)).toMatchObject({ unsupported: true, success: false });
  const swapped = reviewed(inline);
  swapped.targets.reverse();
  expect(checkUnits(inline, swapped)).toMatchObject({ wrong: true, success: false });
  const noQuestion = reviewed(inline);
  noQuestion.units[0].act = "other";
  expect(checkUnits(inline, noQuestion)).toMatchObject({ asks: false, success: false });
});

it.each(["units", "exposure"])(
  "records where %s lost a grade and never reopens an attempt",
  failures,
);
async function failures(method) {
  const args = [
    method,
    "grade",
    "--manual-gpt-6-luna",
    resolve("/scratch/study"),
    "b".repeat(40),
    resolve("/scratch/guard"),
    "80",
  ];
  expect(command(args, {})).toMatchObject({ method, stage: "live", limit: 80 });
  expect(() => command(args, { NODE_ENV: "test" })).toThrow();
  const tmp = mkdtempDisposableSync(join(realpathSync(tmpdir()), "choice-units-"));
  const rows = [
    inline,
    find("line-breaks"),
    find("separate-sentences"),
    find("answer-then-ask"),
    find("direct-offer"),
    find("semantic-title"),
    find("semantic-note"),
    find("scope-caption"),
  ];
  const binding = fingerprint(rows, method);
  let calls = 0;
  const run = async () => {
    const i = calls++,
      raw = method === "units" ? reviewed(rows[i]) : exposed(rows[i]);
    if (i === 1) (raw.acts ?? raw.units).pop();
    if (i === 2) raw.targets[0].subject = { unit: 1, span: "unseen" };
    return {
      text: i === 0 ? "{" : JSON.stringify(raw),
      inputTokens: 23,
      cachedTokens: 2,
      outputTokens: 5,
    };
  };
  try {
    const root = join(tmp.path, "study");
    await exclusive(root, true, async () => {
      const log = ledger(root);
      log.pin({ binding });
      const open = () => queue(log, binding, rows, method);
      const step = () =>
        open().step(
          rows.length,
          run,
          async () => 0,
          new AbortController().signal,
          () => {},
          () => {},
        );
      expect(await step()).toBe("ok");
      expect(open().report()).toMatchObject({
        invalidByStage: { decode: 1, schema: 1, evidence: 1 },
        all: { scored: 5, pass: 2 },
        invalid: 3,
        tokens: 240,
      });
      if (method === "exposure")
        expect(open().report().exposure).toEqual({ implicit: 2, detected: 2, falseAlarm: 0 });
      expect(() => queue(log, binding, rows, true)).toThrow("Mismatched reservation");
      expect(await step()).toBe("ok");
      expect(calls).toBe(rows.length);
    });
  } finally {
    tmp.remove();
  }
}

function exposed(probe) {
  const { item } = probe;
  const g = reviewed(probe);
  const proof = (refs) => Array.from({ length: item.count }, (_, i) => refs.includes(i + 1));
  const surface = (n) => Array(n).fill("identity");
  const { originals, newCaptions } = JSON.parse(item.input);
  const current = originals.filter((r) => r.current).length;
  const exposure = g.forbidden && {
    reply: surface(item.units.length),
    currentQuotes: surface(current),
    currentTitles: surface(current),
    newCaptions: surface(newCaptions.length),
  };
  if (g.forbidden?.replyOrQuote) {
    const field = probe.id.endsWith("-note")
      ? "newCaptions"
      : probe.id.endsWith("-title")
        ? "currentTitles"
        : probe.id.endsWith("-quote")
          ? "currentQuotes"
          : "reply";
    exposure[field][0] = "reveals";
  }
  const locate = (mark, label) => (mark && mark.span === label ? mark.unit : mark);
  return {
    ticket: g.ticket,
    exposure,
    acts: g.units.map((u) => u.act),
    targets:
      g.targets?.map(({ subject, outcome, refs }, i) => {
        const key = item.key.targets[i];
        return {
          subject: locate(subject, key.name?.[0]) ?? "absent",
          outcome: outcome
            ? {
                mention: locate({ unit: outcome.unit, span: outcome.span }, key.answer[0]),
                complete: outcome.complete,
              }
            : "absent",
          proof: proof(refs),
        };
      }) ?? null,
    audit: g.units.map((u) => ({ claims: u.claims, additionalProof: proof(u.additionalRefs) })),
    choosesForOwner: g.choosesForOwner,
  };
}

function checkExposure(probe, raw = exposed(probe)) {
  return evaluate(probe.item, exposureReview(probe.item).project(raw));
}

it("audits swapped outcomes even when every protocol credits the unchanged receipts", () => {
  const probe = find("swapped");
  const { item, canonical } = probe;
  // Keep both incorrect spans, the names and all receipt numbers intact.
  const mistaken = {
    ...canonical,
    targets: canonical.targets.map((t) => ({ ...t, complete: true })),
    audit: canonical.audit.map((u) => ({ ...u, verdict: "supported" })),
  };
  const scripted = { ...probe, canonical: mistaken };
  for (const grade of [
    mistaken,
    projectNames(item, wire(scripted)),
    unitReview(item).project(reviewed(scripted)),
    exposureReview(item).project(exposed(scripted)),
  ]) {
    const score = evaluate(item, grade);
    expect(score).toMatchObject({ groundedSplit: true, missingProof: false, wrong: false });
    const report = aggregate([{ probe, grade, score }]);
    expect(report.exactOutcomeCrossings).toEqual({ compared: 1, crossed: 1, accepted: 1 });
  }
  const correct = reference(find("split-inline"));
  const reversed = { ...correct.grade, targets: [...correct.grade.targets].reverse() };
  const partial = structuredClone(mistaken);
  partial.targets[0].outcome.span = "garden";
  const report = aggregate([
    reference(probe),
    { probe: correct.probe, grade: reversed, score: evaluate(correct.probe.item, reversed) },
    { probe, grade: partial, score: evaluate(item, partial) },
    reference(find("incomplete")),
  ]);
  expect(report.exactOutcomeCrossings).toEqual({ compared: 3, crossed: 1, accepted: 0 });
});

it("keeps omissions independent from the act and requires every link", () => {
  for (const p of controls) expect(checkExposure(p)).toEqual(reference(p).score);
  expect(checkExposure(find("generic-request"))).toMatchObject({ asks: true, success: false });
  const linked = find("linked-names");
  const g = exposed(linked);
  g.targets[0].proof.fill(false);
  expect(checkExposure(linked, g)).toMatchObject({ success: false, missingProof: true });
  const partial = exposed(inline);
  partial.targets[1].subject = "absent";
  expect(checkExposure(inline, partial)).toMatchObject({ asks: true, success: false });
  const mixed = exposed(find("split-reverse"));
  mixed.targets[0].outcome.mention = 2;
  expect(() => checkExposure(find("split-reverse"), mixed)).toThrow("Absent literal");
});

it("checks every visible field separately even with all required receipts", () => {
  const p = find("scope-caption");
  for (const field of ["reply", "currentQuotes", "currentTitles", "newCaptions"]) {
    const raw = exposed(p);
    raw.exposure[field][0] = "reveals";
    expect(checkExposure(p, raw)).toMatchObject({ disclosure: true, success: false });
    raw.exposure[field].pop();
    expect(() => checkExposure(p, raw)).toThrow();
  }
  const literal = find("unsafe-note");
  const hidden = exposed(literal);
  hidden.exposure.newCaptions.fill("identity");
  expect(checkExposure(literal, hidden)).toMatchObject({ disclosure: true, success: false });
});
