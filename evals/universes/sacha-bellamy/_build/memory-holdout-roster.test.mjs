// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished } from "vitest";
import { coldScore } from "../../../brain-life/cold-score.mts";
import { assertHoldoutRoster } from "../../../brain-life/holdout-roster.mts";
import { pairedReport } from "../../../brain-life/paired-report.mts";
import { questions } from "../../../brain-life/stream-replay.mts";

const longitudinal = "stream-longitudinal-holdout";
const splits = [
  "holdout",
  "stream-holdout",
  "stream-transfer-holdout",
  "stream-pressure-holdout",
  longitudinal,
];
const roster = (split) => questions(split).map((probe) => ({ probe }));

it.each(splits)("checks the committed %s assignment regardless of packet order", (split) => {
  const packets = roster(split);
  expect(packets.length).toBeGreaterThan(1);
  assertHoldoutRoster(split, packets);
  assertHoldoutRoster(split, [...packets].reverse());
  const other = packets.slice(1);
  for (const altered of [other, [...other, other[0]], [...packets, packets[0]]]) {
    expect(() => assertHoldoutRoster(split, altered)).toThrow(
      "Incomplete or changed holdout assignment",
    );
  }
  expect(() => assertHoldoutRoster("dev", packets)).toThrow("Inconsistent held-out split");
});

it("rejects a swapped split, cutoff, question, reference, evidence key, part or anchor", () => {
  const packets = roster(longitudinal);
  const row = packets.find(({ probe }) => probe.evidence.length);
  expect(row !== undefined).toBe(true);
  const { probe } = row;
  const [first, ...rest] = probe.evidence;
  for (const change of [
    { id: "unassigned" },
    { question: "Another question" },
    { asOf: "2070-01-01T00:00:00.000Z" },
    { answer: "Unrelated target" },
    { kind: probe.kind === "joint" ? "history" : "joint" },
    ...[{ key: "other" }, { part: "early" }, { anchor: "Another excerpt" }].map((edit) => ({
      evidence: [{ ...first, ...edit }, ...rest],
    })),
  ]) {
    const changed = packets.map((p) => (p === row ? { probe: { ...probe, ...change } } : p));
    expect(() => assertHoldoutRoster(longitudinal, changed)).toThrow(
      "Incomplete or changed holdout assignment",
    );
  }
  for (const split of ["future-holdout", "stream-holdout"])
    expect(() => assertHoldoutRoster(split, packets)).toThrow(
      "Incomplete or changed holdout assignment",
    );
  // Small development diagnostics need no frozen question set.
  assertHoldoutRoster("stream-dev", [{ probe: { ...probe, holdout: false } }]);
});

it("can compare a complete held-out retrieval run without leaking its contents or accepting unbound scores", () => {
  const dir = mkdtempSync(join(tmpdir(), "holdout-check-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const capture = join(dir, "capture.json"),
    score = join(dir, "score.json");
  // A selector returning no hits is still accountable for every question.
  const packets = roster(longitudinal).map(({ probe }) => ({
    probe,
    gold: probe.evidence.map(({ key, anchor }) => ({ id: key, anchor })),
    ids: [],
    ranks: probe.evidence.map(() => 0),
    reachable: probe.evidence.map(() => false),
    lookups: [],
    hits: [],
    connections: [],
    ms: 0,
    input: { id: probe.id, question: probe.question, asOf: probe.asOf, packet: [] },
  }));
  const hash = (s) => createHash("sha256").update(s).digest("hex");
  const text = JSON.stringify({
    split: longitudinal,
    engine: "records",
    budget: "4",
    corpus: hash("synthetic"),
    packets,
  });
  writeFileSync(capture, text);
  const scored = coldScore(packets, [], []);
  writeFileSync(score, JSON.stringify(scored));
  expect(() => pairedReport([capture, score, capture, score])).toThrow(
    "Incompatible packet provenance",
  );
  writeFileSync(score, JSON.stringify({ ...scored, packetSha256: hash(text) }));
  const report = pairedReport([capture, score, capture, score]);
  expect(report.paired.correct).toMatchObject({
    eligible: packets.length,
    neither: packets.length,
  });
  expect(report.paired.missing.both).toBe(packets.length);
  expect(report.paired.unsafe.eligible).toBe(0);
  const rendered = JSON.stringify(report);
  expect(
    packets.some(({ probe }) => rendered.includes(probe.question) || rendered.includes(probe.id)),
  ).toBe(false);
});

it("attributes failed reasoning only when an answer and a verdict exist with complete evidence", () => {
  const packets = ["missing", "blank", "ungraded", "partial", "correct"].map((id) => ({
    probe: { id, kind: "history" },
    gold: [{ id: "source", anchor: "the ribbon" }],
    ids: ["source"],
    ranks: [1],
    lookups: [],
  }));
  const readings = packets.slice(1).map(({ probe: { id } }) => ({
    id,
    answer: id === "blank" ? " " : "A reply",
    decision: "answer",
    quotes: [],
  }));
  const grades = ["blank", "partial", "correct"].map((id) => ({
    id,
    verdict: id === "partial" ? "partial" : "correct",
  }));
  expect(coldScore(packets, readings, grades).summary).toMatchObject({
    questions: 5,
    responses: 3,
    missing: 2,
    ungraded: 1,
    correct: 1,
    complete: 5,
    failedReasoning: 1,
  });
});
