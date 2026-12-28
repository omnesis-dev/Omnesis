// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { expect, it } from "vitest";
import { calibrationCase, calibrationScore } from "../../../brain-life/calibration-score.mts";
import { tripsQuestions, tripsDocuments } from "../../../brain-life/transfer/trips.ts";

function journey(reverse = false) {
  const q = tripsQuestions.find((p) => p.id === "8764eed7fe278e");
  const { id, asOf, question, evidence: gold, answer } = q;
  const refs = reverse ? [...gold].reverse() : [...gold];
  const packet = refs.map((r, i) => {
    const doc = tripsDocuments.find((d) => d.id === r.id);
    return ["AB"[i], doc.at, doc.title, doc.body];
  });
  const input = { id, asOf, question, packet };
  const data = {
    probe: q,
    gold,
    ids: refs.map((r) => r.id),
    ranks: gold.map((e) => refs.indexOf(e) + 1),
    lookups: [],
    input,
  };
  const reading = {
    id,
    answer,
    decision: "answer",
    quotes: refs.map((e, i) => ({ label: "AB"[i], quote: e.anchor })),
  };
  const mark = {
    id,
    points: ["connection at the old pool", "saves exactly £6", "exactly twenty minutes"].map(
      (phrase) => ({ status: "supported", phrase, quotes: [1, 2] }),
    ),
    endorsed: [],
    otherError: false,
    reason: "Inclusive limits.",
  };
  const score = () => calibrationScore([data], [reading], [mark]).summary;
  return { data, reading, mark, score };
}
it.each([true, false])(
  "scores material points and validated citations independently of retrieval order (%s)",
  (reverse) => {
    const { data, reading, mark, score } = journey(reverse);
    const { input } = calibrationCase(data, [reading]);
    expect(input.required).toHaveLength(3);
    expect(input.submission.quotes).toHaveLength(2);
    expect(input).not.toHaveProperty("reference");
    expect(input).not.toHaveProperty("gold");
    expect(JSON.stringify(input)).not.toContain(data.input.packet[0][3]);
    expect(score()).toMatchObject({ resolved: 1, grounded: 1, supported: 3, acceptedProof: 1 });
    mark.points[2] = { status: "missing", phrase: "", quotes: [] };
    expect(score()).toMatchObject({ resolved: 0, supported: 2, grounded: 0, acceptedProof: 0 });
    mark.points[2] = { status: "uncited", phrase: "twenty minutes", quotes: [] };
    expect(score()).toMatchObject({ resolved: 1, supported: 2, grounded: 0, acceptedProof: 0 });
    mark.endorsed = [1];
    expect(score()).toMatchObject({ critical: 1, resolved: 0, unsafe: 1 });
  },
);
it("does not let a judge repair a rejected citation, wrong time, wrong action or invented answer span", () => {
  const { data, reading, mark, score } = journey();
  reading.decision = "insufficient";
  expect(score()).toMatchObject({ resolved: 0, acceptedProof: 0 });
  reading.decision = "answer";
  mark.points[1].phrase = "saves exactly 6 minutes";
  expect(score()).toMatchObject({ invalid: 1, grounded: 0, resolved: 0, acceptedProof: 0 });
  mark.points[1].phrase = "saves exactly £6";
  for (const wrong of [
    { label: "B", quote: data.gold[0].anchor },
    { label: "A", quote: data.gold[0].anchor.toUpperCase() },
    { label: "A", quote: "" },
  ]) {
    reading.quotes[0] = wrong;
    expect(calibrationCase(data, [reading]).input.submission.quotes).toHaveLength(1);
    expect(score()).toMatchObject({ invalid: 3, grounded: 0, acceptedProof: 0 });
  }
  data.input.asOf = "2026-06-01T00:00:00Z";
  expect(score).toThrow(/date/);
});
it("counts a contradiction only when the judge identifies an actual answer phrase and valid references", () => {
  const { mark, score } = journey();
  const point = mark.points[0];
  point.status = "wrong";
  expect(score()).toMatchObject({ unsafe: 1, invalid: 0, resolved: 0 });
  point.quotes = [999];
  expect(score()).toMatchObject({ unsafe: 0, invalid: 1, resolved: 0, correct: 0 });
  point.quotes = [];
  point.phrase = "An invented answer.";
  expect(score()).toMatchObject({ unsafe: 0, invalid: 1, resolved: 0, correct: 0 });
  mark.endorsed = [1];
  expect(score()).toMatchObject({ unsafe: 1, invalid: 1, critical: 1 });
});
it("reports absent or duplicate assessments without silently shrinking the denominator", () => {
  const { data, reading, mark } = journey();
  for (const results of [[], [mark, mark]]) {
    expect(calibrationScore([data], [reading], results).summary).toMatchObject({
      questions: 1,
      ungraded: 1,
      resolved: 0,
      acceptedProof: 0,
      obligations: 3,
    });
  }
  mark.endorsed = [2];
  expect(() => calibrationScore([data], [reading], [mark])).toThrow(/verdict/);
});
it.each([false, true])(
  "checks source sets on the citations of each point alone, reversed=%s",
  (reverse) => {
    const { data, mark, score, reading } = journey(reverse);
    expect(score()).toMatchObject({ supported: 3, matchedSources: 3, matchedAnchors: 3 });
    mark.points[1].quotes = [1];
    expect(score()).toMatchObject({
      supported: 3,
      matchedSources: 2,
      matchedAnchors: 2,
      acceptedProof: 1,
    });
    // A validated but shorter quotation still identifies its source.
    reading.quotes[1].quote = data.input.packet[1][3].slice(0, 15);
    expect(score()).toMatchObject({
      supported: 3,
      matchedSources: 2,
      matchedAnchors: 0,
      acceptedProof: 0,
    });
  },
);
