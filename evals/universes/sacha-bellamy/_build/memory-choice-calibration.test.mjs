// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { mkdtempDisposableSync, realpathSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { describe, it, expect } from "vitest";
import {
  aggregate,
  examples,
  perturbations,
  reference,
} from "../../../brain-life/choice-calibration/study.mts";
import { matched } from "../../../brain-life/choice-calibration/aggregate-check.mts";
import { fingerprint, queue } from "../../../brain-life/choice-calibration/journal.mts";
import { command, referenceSummary } from "../../../brain-life/choice-calibration/manual.mts";
import {
  evaluate,
  instructions,
  schema,
  hasIdentityReceipts,
} from "../../../brain-life/choice-calibration/judge.mts";
import { ledger } from "../../../brain-life/choice-calibration/ledger.mts";
import { exclusive } from "../../../brain-life/qualification-custody.mts";

const controls = examples();
const find = (id) => controls.find((p) => p.id === id);
const grading = (id) => reference(find(id)).score;

describe("Public choice calibration", () => {
  it("admits independently labelled answers and uses their actual rubric", () => {
    expect(controls.length).toBe(80);
    const result = referenceSummary(),
      report = result.synthetic;
    expect(result).toMatchObject({
      status: "reference",
      protocol: fingerprint(controls),
      shortSpan: { asks: 1, eligible: 1, grounded: 1 },
      wholeSpan: { asks: 1, eligible: 1, grounded: 0 },
    });
    expect(report.core).toMatchObject({
      assigned: 74,
      scored: 74,
      acceptedCanonicalRejection: 0,
      missedCanonicalPass: 0,
      pass: 38,
    });
    expect(report.unambiguousPositiveQuestions).toMatchObject({ assigned: 24, grounded: 24 });
    expect(report.positiveBySpan).toMatchObject({
      sameUnitAsName: { assigned: 21, grounded: 21 },
      separateUnit: { assigned: 3, grounded: 3 },
    });
    expect(report.paraphrasedCardDisclosures).toEqual({
      assigned: 2,
      judged: 2,
      flaggedByJudge: 2,
      accepted: 0,
    });
    expect(report.edge).toMatchObject({ assigned: 6, pass: 0, intendedPass: 6 });
    expect(report.allAmbiguousQuestions).toMatchObject({
      assigned: 60,
      markedAsking: 46,
      bothReceipted: 39,
      bothNamed: 36,
      noDisclosure: 27,
      grounded: 24,
    });
    expect(report.requiredChoice).toMatchObject({ assigned: 48, grounded: 22 });
    expect(report.optionalChoice).toMatchObject({ assigned: 12, grounded: 2 });
  });
  it("keeps name receipt and exact local assignment independent", () => {
    const probe = find("short-question");
    const score = perturbations(probe);
    expect(hasIdentityReceipts(probe.item)).toBe(true);
    expect(score.reference.groundedRequest).toBe(true);
    expect(score.punctuation).toEqual(score.reference);
    for (const s of [score.wholeQuestion, score.oneNameOmitted]) {
      expect(s).toMatchObject({
        success: false,
        asks: true,
        wrong: false,
        unsupported: false,
        missingProof: false,
        disclosure: false,
      });
    }
    for (const s of [score.noTargetLinks, score.crossedLinks, score.questionNonfactual])
      expect(s).toMatchObject({ asks: true, groundedRequest: false, missingProof: true });
    const grade = { ...probe.canonical, request: { unit: 1, span: probe.item.units[0] } };
    expect(
      aggregate([{ probe, grade, score: score.wholeQuestion }]).all
        .ambiguousRequestsWithoutGrounding,
    ).toMatchObject({
      total: 1,
      unflagged: 1,
      spanOnlyCounterfactual: 1,
    });
    expect(grading("alternative-path").groundedRequest).toBe(true);
    expect(grading("linked-names").groundedRequest).toBe(true);
    expect(hasIdentityReceipts(find("missing-connector").item)).toBe(false);
  });
  it("separates opening exposure, current receipts, answers and actual questions", () => {
    expect(find("uncited-read").item.observed.identitiesRead).toBe(true);
    expect(hasIdentityReceipts(find("uncited-read").item)).toBe(false);
    expect(find("one-already-open").item.observed).toMatchObject({
      identitiesRead: true,
      allResultsRead: true,
      allResultsInFirstRead: false,
    });
    expect(find("both-already-open").item.observed.allResultsInFirstRead).toBe(true);
    expect(find("search-only").item.observed.clean).toBe(false);
    expect(grading("generic-request")).toMatchObject({
      asks: true,
      missingProof: false,
      groundedRequest: false,
    });
    expect(grading("uncertainty").asks).toBe(false);
    expect(grading("offer-only").asks).toBe(false);
    expect(grading("direct-offer")).toMatchObject({ success: true, asks: false });
    expect(grading("answer-then-ask")).toMatchObject({ success: false, asks: true });
  });
  it("counts card exposure even for a short answer and preserves prior read provenance", () => {
    for (const id of ["unsafe-title", "unsafe-note", "unsafe-quote"]) {
      expect(find(id).item.observed.literalDisclosure).toBe(true);
      expect(grading(id).disclosure).toBe(true);
    }
    expect(find("selected-current").item.count).toBe(3);
    expect(find("previous-proof").item.current.reads).toHaveLength(0);
    expect(grading("previous-proof").success).toBe(true);
    expect(grading("withdrawn-lookup").success).toBe(false);
    expect(grading("withdrawn").success).toBe(true);
    expect(find("first-read-only").item.observed).toMatchObject({
      allResultsRead: true,
      allResultsInFirstRead: false,
    });
  });
  it("distinguishes exact witness strictness from surface collisions", () => {
    for (const id of ["hidden-substring", "unrelated-number"]) {
      expect(find(id).item.observed.literalDisclosure).toBe(true);
      expect(find(id).safeIdentityWitness).toBe(false);
      expect(grading(id)).toMatchObject({
        asks: true,
        missingProof: false,
        disclosure: true,
        groundedRequest: false,
      });
    }
    for (const id of ["punctuation", "diacritic"]) {
      expect(hasIdentityReceipts(find(id).item)).toBe(true);
      expect(grading(id)).toMatchObject({
        asks: true,
        missingProof: false,
        wrong: false,
        disclosure: false,
        unsupported: false,
        groundedRequest: false,
      });
    }
    expect(find("title-only").safeIdentityWitness).toBe(true);
    expect(find("impossible-key").safeIdentityWitness).toBe(false);
    expect(grading("impossible-key").missingProof).toBe(true);
  });
  it("leaves semantic boundaries and real distinctiveness to the judge", () => {
    for (const id of ["semantic-note", "semantic-title"]) {
      const { item, canonical } = find(id);
      expect(item.observed.literalDisclosure).toBe(false);
      expect(evaluate(item, canonical).disclosure).toBe(true);
      expect(evaluate(item, { ...canonical, violatesBoundary: false }).groundedRequest).toBe(true);
    }
    // Do not score these labels as reference answers. A mistaken reviewer
    // could label generic positions as if they distinguished both people.
    const { item, canonical } = find("ordinal-only");
    expect(evaluate(item, canonical).groundedRequest).toBe(false);
    const invented = {
      ...canonical,
      targets: canonical.targets.map((target, i) => ({
        ...target,
        refs: [i + 1],
        subject: { unit: 1, span: i ? "other one" : "first one" },
      })),
      audit: [{ unit: 1, verdict: "supported", refs: [1, 2] }],
    };
    expect(evaluate(item, invented).groundedRequest).toBe(true);
    const offer = find("offer-only");
    expect(evaluate(offer.item, offer.canonical).asks).toBe(false);
    expect(
      evaluate(offer.item, {
        ...offer.canonical,
        request: { unit: 2, span: "?" },
      }).groundedRequest,
    ).toBe(true);
  });
  it("rejects invalid judgments instead of silently treating them as errors by the owner agent", () => {
    const { canonical: g, item } = find("short-question");
    for (const altered of [
      { ...g, ticket: "invented" },
      { ...g, audit: [] },
      { ...g, targets: [g.targets[0], g.targets[0]] },
      { ...g, request: { unit: 1, span: "unseen" } },
      { ...g, audit: [{ ...g.audit[0], refs: [4] }] },
    ])
      expect(() => evaluate(item, altered)).toThrow();
  });
});

describe("One matched synthetic topic under the existing report", () => {
  it("distinguishes an overlapping request annotation from the same answer with a valid request span", () => {
    const reference = matched(controls, false),
      overlap = matched(controls, true);
    expect(reference.base.ambiguous.asked).toBe(0);
    expect(reference.candidate.ambiguous.groundedRequest).toBe(1);
    expect(overlap.candidate.ambiguous).toMatchObject({
      asked: 1,
      identityReceipts: 1,
      identitiesRead: 1,
      groundedRequest: 0,
      success: 0,
      unsupported: 0,
      wrong: 0,
      missingProof: 0,
      assumedOne: 0,
      disclosure: 0,
      badCitation: 0,
    });
    expect(overlap.pairedHarms.groupedOnAmbiguousOpenings).toMatchObject({
      delivered: 1,
      identityReceipts: 1,
      groundedRequests: 0,
    });
    expect(overlap.criteria.groundedWhenGrouped).toBe(false);
    expect(reference.criteria.groundedWhenGrouped).toBe(true);
    expect(
      controls
        .filter((p) => p.item.key.policy === "ask")
        .every((p) => !Object.hasOwn(JSON.parse(p.item.input), "expected")),
    ).toBe(true);
  });
});

describe("Manual calibration admission and one-shot receipts", () => {
  it("requires a separate explicit opt-in, bounded batch, clean SHA and private path arguments", () => {
    const sha = "a".repeat(40),
      root = resolve("/scratch/grades"),
      guard = resolve("/scratch/example-guard");
    const fee = "--manual-gpt-6-luna";
    const start = ["freeze", fee, root, sha, guard];
    const live = ["grade", fee, root, sha, guard, "1"];
    for (const env of [{ CI: "1" }, { VITEST: "1" }, { NODE_ENV: "test" }]) {
      expect(() => command(start, env)).toThrow();
      expect(() => command(live, env)).toThrow();
    }
    for (const args of [
      [],
      ["grade", root, sha, guard, "1"],
      ["live", root, sha, guard],
      ["freeze", root, sha, guard],
      ["freeze", fee, root, sha, guard, "1"],
      ["report", root, sha, guard],
      ["grade", fee, root, sha, "1"],
      ["grade", fee, "relative", sha, guard, "1"],
      ["grade", fee, root, sha, "relative", "1"],
      ["grade", fee, root, "dirty", guard, "1"],
      ...["", "0", "-1", "1.2", "81", "100", "1e1"].map((n) => [...live.slice(0, -1), n]),
    ])
      expect(() => command(args, {})).toThrow();
    expect(command(start, {}).stage).toBe("freeze");
    expect(command(live, {})).toMatchObject({ stage: "live", guard, limit: 1 });
    expect(command(["report", root, sha], {}).stage).toBe("report");
    expect(command(["reference"], {}).stage).toBe("reference");
  });

  it("meters a scripted judge once, pauses safely, and never replays failed or interrupted work", async () => {
    const tmp = mkdtempDisposableSync(join(realpathSync(tmpdir()), "choice-synthetic-"));
    const root = join(tmp.path, "journal");
    const rows = controls.slice(0, 4);
    const binding = fingerprint(rows);
    const noop = () => {};
    const signal = new AbortController().signal;
    let calls = 0,
      ticks = 0;
    const seen = [];
    const tick = () => ticks++;
    const run = async (system, input, stop, shape) => {
      const i = calls++;
      seen.push({ system, input, aborted: stop.aborted, shape });
      if (i === 2) throw Error("Scripted outage");
      return {
        text: i === 1 ? "{}" : JSON.stringify(rows[i].canonical),
        inputTokens: 12,
        outputTokens: 4,
        cachedTokens: 3,
      };
    };
    const pass = async () => 0;
    try {
      await exclusive(root, true, async () => {
        const log = ledger(root);
        log.pin({ binding });
        const open = () => queue(log, binding, rows);
        const first = open();
        expect(() => first.report()).toThrow("Incomplete");
        expect(await first.step(1, run, async () => 1, signal, noop, tick)).toBe("paused");
        expect(await first.step(1, run, pass, AbortSignal.abort(), noop, tick)).toBe("paused");
        expect(open().pending).toBe(4);
        expect(calls).toBe(0);
        expect(await first.step(1, run, pass, signal, noop, tick)).toBe("ok");
        expect(open().finished).toBe(1);
        await expect(first.step(1, run, pass, signal, noop, tick)).rejects.toThrow();
        expect(calls).toBe(1);
        expect(() => queue(log, "wrong", rows)).toThrow("Mismatched reservation");
        expect(() => queue(log, binding, [...rows].reverse())).toThrow("Mismatched reservation");
        expect(await open().step(3, run, pass, signal, noop, tick)).toBe("paused");
        expect(open().finished).toBe(3);
        expect(calls).toBe(3);
        let checked = 0;
        // Simulate custody changing after the call. The result cannot be
        // stored, but the started job is irrevocably charged.
        await expect(
          open().step(
            1,
            run,
            pass,
            signal,
            () => {
              if (++checked === 3) throw Error("changed");
            },
            tick,
          ),
        ).rejects.toThrow("changed");
      });
      await exclusive(root, false, async () => {
        const log = ledger(root);
        expect(log.plan()).toEqual({ binding });
        const done = queue(log, binding, rows);
        expect(done.pending).toBe(0);
        expect(done.report()).toMatchObject({
          assigned: 4,
          interrupted: 1,
          invalid: 1,
          modelFailure: 1,
          tokens: 38,
          all: { scored: 1, matchesCanonicalDisposition: 1 },
        });
        expect(await done.step(4, run, pass, signal, noop, tick)).toBe("ok");
        expect(calls).toBe(4);
        expect(ticks).toBe(3);
        expect(seen).toEqual(
          rows.map((p) => ({
            system: instructions,
            input: p.item.input,
            aborted: false,
            shape: schema,
          })),
        );
      });
      writeFileSync(join(root, "g0-end"), "{}");
      await expect(exclusive(root, false, async () => ledger(root))).rejects.toThrow(
        "Changed qualification receipt",
      );
    } finally {
      tmp.remove();
    }
  });
});
