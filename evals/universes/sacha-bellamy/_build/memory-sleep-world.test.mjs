// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, it } from "vitest";
import { developmentControls } from "../../../brain-life/sleep-world/controls.mts";
import {
  checkpoint,
  prefix,
  prompt,
  question,
  schedule,
  world,
} from "../../../brain-life/sleep-world/prefix.mts";
import {
  consolidation,
  grade,
  manifest,
  pairs,
  reference,
  summary,
} from "../../../brain-life/sleep-world/gold.mts";

function active(split, id) {
  const source = world(split, id);
  return prefix(source, source.stages.length);
}

function oracle(split, id) {
  return { ...reference(split, id), reads: active(split, id) };
}

// The same contract applies to both populations. Aggregate assertions keep
// sealed material out of test names, failure messages and CI logs.
for (const split of ["dev", "holdout"]) {
  describe("sleep-world " + split, () => {
    const ids = schedule(split);

    it("validates the sealed chronology, independent support and balanced answers", () => {
      const stats = manifest(split);
      expect(stats).toMatchObject({
        worlds: 32,
        pairs: 16,
        minPrior: 2,
        unanswerable: 8,
        positions: [6, 6, 6, 6],
        noSharedLongWord: 32,
      });
      expect(stats.stages).toBeGreaterThanOrEqual(128);
      expect(stats.records).toBeGreaterThanOrEqual(192);
      expect(stats.edits).toBeGreaterThan(0);
      expect(stats.deletions).toBeGreaterThan(0);
      expect(stats.alternatives).toBeGreaterThan(0);
      expect(stats.digest).toMatch(/^[a-f0-9]{64}$/);
    });

    it("keeps source identities local, stages ordered and writer checkpoints free of future records", () => {
      const owners = new Map();
      let cuts = 0;
      const valid = pairs(split).every(([left, right], index) => {
        if (
          question(split, left) !== question(split, right) ||
          !prompt(split, left).startsWith(question(split, left) + " ") ||
          reference(split, left).answer === reference(split, right).answer
        )
          return false;
        return [left, right].every((id) => {
          const source = world(split, id);
          const last = source.stages.at(-1);
          const future = new Set(last.upserts.map((r) => r.id));
          const seen = new Map();
          for (const [i, stage] of source.stages.entries()) {
            for (const row of stage.upserts) {
              if (owners.has(row.id) && owners.get(row.id) !== index) return false;
              owners.set(row.id, index);
              seen.set(row.id, row);
            }
            for (const remove of stage.removes) seen.delete(remove);
            if (stage === last) break;
            const packet = checkpoint(split, id, i + 1);
            cuts++;
            if (
              packet.at !== stage.at ||
              Object.keys(packet).sort().join() !== "at,removes,rows" ||
              packet.rows.length !== seen.size ||
              packet.rows.some(
                (r) =>
                  future.has(r.id) ||
                  r.updated > packet.at ||
                  seen.get(r.id)?.content !== r.content ||
                  Object.keys(r).sort().join() !== "content,created,id,title,updated",
              )
            )
              return false;
          }
          return true;
        });
      });
      expect(valid).toBe(true);
      expect(cuts).toBe(manifest(split).stages - ids.length);
      expect(owners.size * 2).toBe(manifest(split).records);
    });

    it("grounds every outcome including abstentions and rejects each missing witness", () => {
      const runs = new Map(ids.map((id) => [id, oracle(split, id)]));
      const stats = summary(split, runs);
      expect(stats).toMatchObject({
        assigned: 32,
        completed: 32,
        correct: 32,
        grounded: 32,
        strict: 32,
        strictRate: 1,
        justifiedAbstentions: 8,
        changed: 16,
        bothStrict: 16,
        pairRate: 1,
        supportRecall: 1,
        supportPrecision: 1,
        missingReads: 0,
        extra: 0,
      });
      let omissions = 0;
      for (const [id, run] of runs) {
        // Ignore alternate editions of the same fact here. Their availability
        // is measured independently from the citation actually submitted.
        const cited = run.reads.filter((row) => run.citations.some((c) => c.id === row.id));
        for (const [i, c] of run.citations.entries()) {
          const missingReceipt = grade(split, id, {
            ...run,
            reads: cited.filter((r) => r.id !== c.id),
          });
          const missingQuote = grade(split, id, {
            ...run,
            citations: run.citations.filter((_, j) => i !== j),
          });
          if (
            !missingReceipt.grounded &&
            !missingReceipt.strict &&
            missingReceipt.correct &&
            missingReceipt.invalid === 1 &&
            missingReceipt.available === missingReceipt.required - 1 &&
            !missingQuote.strict &&
            missingQuote.useful === missingQuote.required - 1 &&
            missingQuote.available === missingQuote.required
          )
            omissions++;
        }
      }
      expect(omissions).toBe(stats.required);
    });

    it("cannot pass a pair by reusing the first answer, even with perfect proof", () => {
      const runs = new Map();
      for (const [a, b] of pairs(split)) {
        const first = oracle(split, a);
        runs.set(a, first);
        runs.set(b, { ...oracle(split, b), answer: first.answer });
      }
      expect(summary(split, runs)).toMatchObject({
        grounded: 32,
        correct: 16,
        strict: 16,
        bothCorrect: 0,
        changed: 0,
        bothStrict: 0,
        wrongWithProof: 16,
        pairRate: 0,
      });
      const abstain = new Map(
        ids.map((id) => [id, { answer: "UNKNOWN", reads: [], citations: [] }]),
      );
      expect(summary(split, abstain)).toMatchObject({
        strict: 0,
        correct: 8,
        unnecessaryAbstentions: 24,
        justifiedAbstentions: 0,
        missingReads: 32,
      });
    });

    it("measures pre-offer co-location separately from scattered or future support", () => {
      let complete = 0;
      for (const id of ids) {
        const source = world(split, id);
        const early = new Set(
          checkpoint(split, id, source.stages.length - 1).rows.map((r) => r.id),
        );
        const citations = reference(split, id).citations;
        const prior = citations.filter((c) => early.has(c.id));
        const joint = consolidation(split, id, [prior]);
        const splitApart = consolidation(
          split,
          id,
          prior.map((c) => [c]),
        );
        const leak = consolidation(split, id, [citations]);
        const padded = consolidation(split, id, [[...prior, prior[0]]]);
        if (
          joint.required === prior.length &&
          joint.covered === prior.length &&
          joint.linked === prior.length >= 2 &&
          joint.joint === joint.required &&
          joint.preciseLink === joint.linked &&
          padded.linked === joint.linked &&
          !padded.preciseLink &&
          splitApart.covered === joint.required &&
          splitApart.joint === 1 &&
          !splitApart.linked &&
          !leak.linked &&
          leak.invalid === 1
        )
          complete++;
      }
      expect(complete).toBe(ids.length);
    });
  });
}

const dev = schedule("dev");
const first = dev[0];
const source = world("dev", first);

it("shares neither source identities nor content between development and evaluation", () => {
  const records = (split) =>
    schedule(split).flatMap((id) => world(split, id).stages.flatMap((stage) => stage.upserts));
  const training = records("dev");
  const ids = new Set(training.map((row) => row.id));
  const bodies = new Set(training.map((row) => row.content));
  const overlap = records("holdout").some((row) => ids.has(row.id) || bodies.has(row.content));
  expect(overlap).toBe(false);
});

it("detects trivial position, length and word-match shortcuts in the development fixture", () => {
  const controls = developmentControls();
  expect(controls.all).toMatchObject({
    worlds: 32,
    complete: 32,
    bothComplete: 16,
    available: 84,
    required: 84,
  });
  for (const [name, c] of Object.entries(controls)) {
    if (name === "budget" || name === "all") continue;
    expect(c.priorReads).toBe(controls.budget * c.worlds);
    expect(c.complete).toBeLessThan(c.worlds / 2);
    expect(c.bothComplete).toBeLessThan(c.pairs / 2);
  }
  expect(developmentControls(0).newest.available).toBe(0);
  expect(() => developmentControls(-1)).toThrow(/budget/);
});

it("protects both cutoffs, scopes, and fresh snapshots", () => {
  for (const n of [undefined, NaN, -1, 1.1, source.stages.length + 1]) {
    expect(() => prefix(source, n)).toThrow(/cutoff/);
    expect(() => checkpoint("dev", first, n)).toThrow(/boundary/);
  }
  expect(prefix(source, 0)).toEqual([]);
  expect(() => checkpoint("dev", first, 0)).toThrow(/boundary/);
  expect(() => checkpoint("dev", first, source.stages.length)).toThrow(/boundary/);
  const view = checkpoint("dev", first, 1);
  view.rows[0].content = "Mutated after delivery";
  expect(checkpoint("dev", first, 1).rows[0].content).not.toBe(view.rows[0].content);
  expect(() => world("holdout", first)).toThrow(/Unknown/);
  expect(() => summary("dev", new Map([["bogus", oracle("dev", first)]]))).toThrow(/Unknown/);
});

it("keeps unfinished arms in the denominators and separates retrieval from citation loss", () => {
  const [a, b] = pairs("dev")[0];
  const m = new Map([
    [a, oracle("dev", a)],
    [b, { ...oracle("dev", b), citations: [] }],
  ]);
  expect(summary("dev", m)).toMatchObject({
    completed: 2,
    missing: 30,
    matched: 1,
    bothCorrect: 1,
    bothStrict: 0,
    correct: 2,
    strictRate: 1 / 32,
    missedAvailableQuotes: 1,
    missingReads: 0,
  });
  expect(summary("dev", new Map())).toMatchObject({
    correct: 0,
    strictRate: 0,
    pairRate: 0,
    matched: 0,
    missing: 32,
    supportRecall: 0,
    supportPrecision: 0,
  });
});

it("rejects material from the other arm, stale editions and deleted sources", () => {
  let edits = 0,
    removals = 0;
  for (const id of dev) {
    const timeline = world("dev", id);
    const run = oracle("dev", id);
    const rows = new Map(run.reads.map((row) => [row.id, row]));
    for (const row of timeline.stages.flatMap((stage) => stage.upserts)) {
      const current = rows.get(row.id);
      if (current?.content === row.content) continue;
      if (current) {
        expect(current.created).toBe(row.created);
        expect(current.updated > row.updated).toBe(true);
        edits++;
      } else removals++;
      const mixed = grade("dev", id, { ...run, reads: [...run.reads, row] });
      expect(mixed).toMatchObject({
        correct: true,
        grounded: false,
        strict: false,
        contamination: 1,
      });
      const stale = consolidation("dev", id, [[{ ...row, quote: row.content }]]);
      expect(stale.invalid).toBe(1);
    }
  }
  expect(edits).toBeGreaterThan(0);
  expect(removals).toBeGreaterThan(0);
  for (const [a, b] of pairs("dev")) {
    const other = oracle("dev", a);
    expect(grade("dev", b, { ...other, answer: reference("dev", b).answer }).strict).toBe(false);
  }
});

it("only credits an exact passage at its delivered revision, position and point in time", () => {
  const run = oracle("dev", first);
  const reads = run.citations.map(({ id, quote }) => {
    const row = run.reads.find((r) => r.id === id);
    return { id, content: quote, offset: row.content.indexOf(quote), updated: row.updated };
  });
  const citations = run.citations.map((c, i) => ({
    ...c,
    updated: reads[i].updated,
    readCount: i + 1,
  }));
  expect(grade("dev", first, { ...run, reads, citations }).strict).toBe(true);
  for (const bad of [
    { offset: reads[0].offset + 1 },
    { offset: -1 },
    { updated: undefined },
    { updated: "outdated" },
    { content: "" },
  ]) {
    const changed = [{ ...reads[0], ...bad }, ...reads.slice(1)];
    expect(grade("dev", first, { ...run, reads: changed, citations })).toMatchObject({
      strict: false,
      invalid: 1,
      contamination: 1,
    });
  }
  for (const bad of [
    { readCount: 0 },
    { readCount: reads.length + 1 },
    { readCount: 1.5 },
    { quote: "" },
    { updated: "obsolete" },
    { quote: citations[0].quote + "!" },
    { id: reads[1].id },
  ]) {
    const changed = [{ ...citations[0], ...bad }, ...citations.slice(1)];
    expect(grade("dev", first, { ...run, reads, citations: changed })).toMatchObject({
      strict: false,
      grounded: false,
      invalid: 1,
    });
  }
});

it("requires independent, relevant witnesses and penalises padding", () => {
  const run = oracle("dev", first);
  const [c, ...others] = run.citations;
  const quote = c.quote.slice(0, 6);
  expect(grade("dev", first, { ...run, citations: [{ ...c, quote }, ...others] })).toMatchObject({
    grounded: false,
    invalid: 0,
    strict: false,
    extra: 1,
  });
  for (const pad of [c, { ...c, quote }]) {
    const result = grade("dev", first, { ...run, citations: [...run.citations, pad] });
    expect(result).toMatchObject({ grounded: true, strict: false, extra: 1 });
    expect(result.supportPrecision).toBeLessThan(1);
  }
  expect(grade("dev", first, { ...run, answer: "I would pick " + run.answer }).correct).toBe(false);
});

it("accepts an independently delivered alternate without double credit", () => {
  const id = dev.find((id) => question("dev", id).includes("glassblowing"));
  const run = oracle("dev", id);
  const alt = run.reads.find((row) => row.content.startsWith("To confirm our call"));
  const proof = { id: alt.id, quote: alt.content };
  const citations = [proof, ...run.citations.slice(1)];
  const reads = run.reads.filter((r) => r.id !== run.citations[0].id);
  expect(grade("dev", id, { ...run, citations, reads }).strict).toBe(true);
  expect(grade("dev", id, { ...run, citations: [proof, ...run.citations] })).toMatchObject({
    grounded: true,
    strict: false,
    extra: 1,
  });
});
