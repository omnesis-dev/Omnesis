// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { expect, it } from "vitest";
import { admittedHistory, wikiAdmission } from "../../../brain-life/wiki-admission.mts";

const at = (day) => new Date(Date.UTC(2026, 2, day)).toISOString();
const record = (id, body) => ({ id, channel: "fixture", title: id, at: at(1), body });
const original = record("request", "Can we use the upper deck?");
const corpus = new Map([
  ["a", original],
  ["b", record("duplicate", original.body)],
  ["c", { ...record("answer", "Yes, until sunset."), arrived: at(4), deleted: at(6) }],
]);
const claim = (id, page, ...sources) => ({ id, page, text: "Check the upper deck.", sources });
const state = (day, ...claims) => ({ asOf: at(day), claims, counter: claims.length });
const probe = (id, day, ...records) => ({
  id,
  asOf: at(day),
  evidence: records.map((id) => ({ id })),
});
const request = claim("c1", "Upper deck", "a", "b");
const answer = claim("c2", "Upper deck", "c");

it("retries a new title after a late independent source arrives and keeps it after support shrinks", () => {
  const history = [
    state(2, request),
    state(3, request),
    state(4, request, answer),
    state(7, request),
  ];
  const old = structuredClone(history);
  const readers = [
    probe("prior", 1, "request"),
    probe("early", 2, "request"),
    probe("late", 4, "request", "answer"),
    probe("after", 7, "request"),
    probe("unknown", 7),
  ];
  const report = wikiAdmission(history, {
    corpus,
    readers,
    facets: [probe("rule", 3, "request", "duplicate")],
  });
  expect(report.pages).toEqual([
    { title: "Upper deck", firstSeen: at(2), firstEligible: at(4), refused: 2 },
  ]);
  expect(report.distinctClaims).toEqual({ total: 2, everWithheld: 1, neverAvailable: 0 });
  expect(report.cutoffs.map((c) => c.withheldClaims)).toEqual([1, 1, 0, 0]);
  expect(report.summary).toMatchObject({
    immediate: 0,
    delayed: 1,
    never: 0,
    claims: 5,
    withheldClaims: 2,
  });
  expect(report.readers).toMatchObject({
    total: 5,
    withTargets: 4,
    documents: 5,
    before: { documents: 4, complete: 3 },
    after: { documents: 3, complete: 2 },
    affected: ["early"],
  });
  expect(report.facets).toMatchObject({
    before: { documents: 2, complete: 1 },
    after: { documents: 0, complete: 0 },
    affected: ["rule"],
  });
  expect(history).toEqual(old);
});

it("counts a source only once across pages and removes a whole claim between cutoffs when a premise vanishes", () => {
  const short = claim("c3", "Request", "a");
  const both = claim("c4", "Site details", "a", "c");
  const history = [state(4, short, both), state(7, short)];
  const report = wikiAdmission(history, {
    corpus,
    readers: [
      probe("both", 5, "request", "request"),
      probe("withdrawn", 6, "request"),
      probe("gone", 6, "answer"),
    ],
  });
  expect(report.summary).toMatchObject({
    immediate: 1,
    delayed: 0,
    never: 1,
    claims: 3,
    withheldClaims: 2,
  });
  expect(report.readers).toMatchObject({
    documents: 3,
    before: { documents: 2, complete: 2 },
    after: { documents: 1, complete: 1 },
    affected: ["withdrawn"],
  });
  expect(report.distinctClaims).toEqual({ total: 2, everWithheld: 1, neverAvailable: 1 });
  expect(report.facets).toBeUndefined();
});

it("requires new eligibility when the same title disappears and later returns", () => {
  const report = wikiAdmission([state(4, request, answer), state(5), state(7, request)], {
    corpus,
    readers: [probe("again", 7, "request")],
  });
  expect(report.pages.map((p) => p.firstEligible)).toEqual([at(4), null]);
  expect(report.readers.affected).toEqual(["again"]);
});

it("replays only the titles eligible on that date without restoring withdrawn titles or losing the writer clock", () => {
  const history = [
    state(2, request),
    state(4, request, answer, claim("c3", "Invoice", "b")),
    state(5),
    state(7, request),
  ];
  const original = structuredClone(history);
  const results = admittedHistory(history, corpus);
  expect(results).toEqual([
    { ...state(2), counter: 1 },
    { ...state(4, request, answer), counter: 3 },
    state(5),
    { ...state(7), counter: 1 },
  ]);
  expect(history).toEqual(original);
});

it("rejects an impossible history, unavailable evidence or a sealed reader", () => {
  const evaluate = (states, readers = []) => wikiAdmission(states, { corpus, readers });
  expect(() => evaluate([state(2, request), state(2, request)])).toThrow();
  expect(() => evaluate([state(2, answer)])).toThrow();
  expect(() => evaluate([state(6, answer)])).toThrow();
  expect(() =>
    evaluate([state(3, request)], [{ ...probe("outside", 3, "request"), holdout: true }]),
  ).toThrow();
});
