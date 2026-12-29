// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { expect, it } from "vitest";
import { createFreshTestMemoryDatabase } from "@omnesis/gateway/src/testing/fresh-database.js";
import { recordKnowledgeDiscoveryTargets } from "@omnesis/gateway/src/brain/knowledge/work-lifecycle.js";
import {
  addLibrary,
  arrival,
  authorities,
  deliver,
  inbox,
  put,
} from "../../../brain-life/interrupt/store.mts";
import { loadCases, stimulus, validate } from "../../../brain-life/interrupt/cases.mts";
import { runJourney } from "../../../brain-life/interrupt/journey.mts";
import { compare, grade, valid } from "../../../brain-life/interrupt/judge.mts";

const { samples, ambient } = loadCases("demo");
const singles = samples.filter((s) => s.review.length === 1);
const multiple = samples.find((s) => s.review.length === 2);
const control = samples.find((s) => !s.review.length);

it("checks the frozen public inputs and removes all grading information", () => {
  expect(samples).toHaveLength(24);
  expect(ambient).toHaveLength(32);
  const item = singles[0];
  const input = stimulus(item);
  expect(input.pages).toEqual(item.pages);
  expect(input.pages).not.toBe(item.pages);
  expect(input.note).toEqual(item.note);
  for (const key of ["review", "field", "language", "kind", "why"])
    expect(input).not.toHaveProperty(key);
  for (const invalid of [
    { review: [] },
    { review: [0, 0] },
    { review: [30] },
    { review: [-1] },
    { link: ["replies-to", 30] },
    { pages: [["Title", "One fact"]] },
    { answer: true },
  ])
    expect(() => validate({ ...item, ...invalid })).toThrow();
  expect(() => validate({ ...control, review: [0] })).toThrow();
});

it("checks delivery and recovery invariants regardless of which claim the matcher picks", async () => {
  const linked = samples.find((s) => s.link && s.shared);
  const result = await runJourney(stimulus(linked), ambient);
  expect(result.eligible).toBe(linked.pages.flatMap((p) => p.slice(1)).length);
  expect(result.background.documents).toBe(32);
  expect(result.issues).toEqual([]);
  expect(result.durable).toEqual(result.mandatory);
  expect(result.rejected).toBe(result.offered ? 4 : 0);
  expect(result.pending).toBeGreaterThanOrEqual(result.mandatory.length);
});

it("only suspends the selected claim when a document supports two statements", () => {
  const db = createFreshTestMemoryDatabase();
  try {
    const input = stimulus(samples.find((s) => s.shared && s.link?.[0] === "replies-to"));
    const facts = addLibrary(db, input);
    const source = deliver(db, input, facts);
    const i = input.link[1];
    const { nodeId, claimId } = facts[i];
    expect(facts.some((f, j) => i !== j && f.documentId === facts[i].documentId)).toBe(true);
    const replay = () =>
      recordKnowledgeDiscoveryTargets(
        db,
        {
          sourceId: source.id,
          sourceRevision: source.revision,
          nodeIds: [nodeId],
          routes: [{ nodeId, claimId, kind: "wiki", reason: "linked_evidence", revision: 1 }],
        },
        arrival,
      );
    const initial = authorities(db, facts, arrival);
    expect(initial.withheld).toEqual([]);
    replay();
    replay();
    expect(authorities(db, facts, arrival).withheld).toEqual([i]);
    const revised = put(
      db,
      inbox,
      "letter",
      ["Seen from the train", "A kestrel above the reed bed."],
      source.created,
      arrival + 1,
    );
    expect(revised.id).toBe(source.id);
    expect(revised.revision).not.toBe(source.revision);
    expect(replay).toThrow(expect.objectContaining({ code: "revision_conflict" }));
    expect(authorities(db, facts, arrival + 1)).toEqual(initial);
  } finally {
    db.close();
  }
});

// Scoring tests use invented receipts so CI enforces the measuring device
// without making any choice of matching algorithm a correctness requirement.
function synthetic(active, change = () => {}) {
  const rows = samples.map((sample) => {
    const mandatory = active.includes(sample) ? [...sample.review] : [];
    const pages = sample.pages.flatMap((page, i) => page.slice(1).map(() => i));
    const planned = new Set(mandatory.map((i) => pages[i])).size;
    const receipt = {
      eligible: pages.length,
      mandatory,
      durable: [...mandatory],
      immediate: [...mandatory],
      delayed: [...mandatory],
      advisory: 0,
      offered: !!planned,
      planned,
      pending: mandatory.length,
      reviewBytes: planned * 400,
      rejected: planned ? 4 : 0,
      issues: [],
      ms: 1,
      background: { documents: 32, mandatory: 0, advisory: 0, pages: 0, ms: 32 },
    };
    const row = { sample, receipt };
    change(row);
    return row;
  });
  return grade("demo", rows);
}

it("requires two clean gains on twelve positives and counts a double hit only once per history", () => {
  const none = synthetic([]);
  const one = synthetic([multiple]);
  expect(valid(none)).toBe(true);
  expect(none.rates.durablePrecision).toBeNull();
  expect(one.quality).toMatchObject({ durable: 2, cleanPositives: 1, cleanControls: 12 });
  expect(compare(none, one)).toMatchObject({ accepted: false, minimumGain: 2 });
  const two = synthetic([multiple, singles[0]]);
  expect(compare(none, two)).toMatchObject({ accepted: true });
  expect(compare(two, two).accepted).toBe(false);
  expect(JSON.stringify(two)).not.toContain(singles[0].pages[0][0]);
});

it("charges collateral loss, maintenance fan-out and incidental work separately", () => {
  const extra = synthetic(samples, ({ sample, receipt }) => {
    if (sample !== control) return;
    receipt.offered = true;
    receipt.mandatory = receipt.durable = receipt.immediate = receipt.delayed = [0];
    receipt.planned = receipt.pending = 1;
    receipt.rejected = 4;
    receipt.reviewBytes = 400;
  });
  const none = synthetic([]);
  expect(valid(extra)).toBe(true);
  expect(compare(none, extra)).toMatchObject({
    accepted: false,
    checks: { preserveControls: false, preservePrecision: false },
  });
  const expensive = compare(synthetic([multiple]), synthetic(singles.slice(0, 4)));
  expect(expensive).toMatchObject({
    accepted: false,
    delta: { plannedPages: 3, durable: 2 },
    checks: { cleanGain: true, moreDurable: true, boundedWork: false },
  });
  const noisy = synthetic(samples, ({ sample, receipt }) => {
    if (sample !== control) return;
    receipt.background.pages = receipt.background.mandatory = 1;
    receipt.delayed = [0];
  });
  expect(compare(none, noisy).checks.noMoreIncidental).toBe(false);
});

it("keeps errors in the denominator and fences missing authority, stale work and altered trials", () => {
  const perfect = synthetic(samples);
  for (const mutate of [
    (row) => {
      row.receipt = null;
    },
    (row) => {
      row.receipt.eligible--;
    },
    (row) => {
      row.receipt.issues.push("obsoleteWrite");
    },
    (row) => {
      row.receipt.durable = [];
    },
    (row) => {
      row.receipt.delayed = [];
    },
    (row) => {
      row.receipt.rejected--;
    },
    (row) => {
      row.receipt.background.documents--;
    },
  ]) {
    const broken = synthetic(samples, (row) => {
      if (row.sample === singles[0]) mutate(row);
    });
    expect(broken.quality.histories).toBe(24);
    expect(broken.quality.changes).toBe(13);
    expect(valid(broken)).toBe(false);
    expect(compare(synthetic([]), broken).accepted).toBe(false);
    expect(compare(broken, perfect).checks.validControl).toBe(false);
  }
  for (const change of [{ split: "sealed" }, { methodHash: "stale" }, { inputHash: "stale" }])
    expect(() => compare(perfect, { ...perfect, ...change })).toThrow();
  expect(() => compare(perfect, {})).toThrow();
});
