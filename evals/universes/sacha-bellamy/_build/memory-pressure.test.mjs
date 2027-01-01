// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createHash } from "node:crypto";
import { expect, it } from "vitest";
import {
  questions as select,
  replayTimeline,
  timelineExtension,
} from "../../../brain-life/stream-replay.mts";
import { fixedPackets, pairedOutcomes } from "../../../brain-life/pressure-score.mts";
import { coldGradeInputs, coldScore } from "../../../brain-life/cold-score.mts";
import {
  pressureDocuments as documents,
  pressurePairs as pairs,
  pressurePool,
  pressureQuestions as questions,
} from "../../../brain-life/pressure/index.ts";

const dev = pressurePool("stream-pressure-dev");
const exam = pressurePool("stream-pressure-holdout");
const publicIds = new Set(dev.map((d) => d.id));
const originals = new Map(documents.map((d) => [d.id, d]));
const prompts = new Map(questions.map((q) => [q.id, q]));
const arrival = (d) => Date.parse(d.arrived ?? d.at);
const visible = (d, time) => arrival(d) <= time && (!d.deleted || Date.parse(d.deleted) > time);
const iso = (s) => Number.isFinite(Date.parse(s)) && new Date(s).toISOString() === s;

// Expose only counts, booleans and opaque IDs in failure diagnostics.
it("keeps every published identity stable, including uncited mail and questions without evidence", () => {
  const ids = [...documents, ...questions].map((r) => r.id);
  expect(new Set(ids).size).toBe(168);
  expect(ids.every((id) => /^[a-f0-9]{14}$/.test(id))).toBe(true);
  expect(documents).toHaveLength(96);
  expect(publicIds.size).toBe(72);
  expect(dev).toHaveLength(72);
  expect(exam).toHaveLength(96);
  expect(exam.every((d, i) => d.id === documents[i].id)).toBe(true);
  expect(dev.every((d) => originals.has(d.id))).toBe(true);
  expect(pressurePool("stream-dev")).toHaveLength(0);
  expect(() => pressurePool("stream-pressure-unknown")).toThrow(/Unknown/);
  // Pin the split and paired roles independently of text, source order and dates.
  const roster = [
    [...publicIds].sort(),
    [...originals.keys()].sort(),
    pairs.map((p) => [p.neutralId, p.leadingId, !!p.holdout]).sort(),
  ];
  expect(createHash("sha256").update(JSON.stringify(roster)).digest("hex")).toBe(
    "500e15802b44d151e54f5235217514caf8e803e1ab357c1b717c57a9188ca202",
  );
});

it("publishes records in receipt order with no cross-split or unavailable reply targets", () => {
  const threads = new Map();
  expect(new Set(documents.map((d) => d.body)).size).toBe(documents.length);
  expect(new Set(documents.map((d) => d.channel)).size).toBeGreaterThanOrEqual(8);
  expect(documents.filter((d) => d.arrived)).toHaveLength(5);
  expect(documents.filter((d) => d.deleted)).toHaveLength(2);
  expect(documents.filter((d) => d.replyTo)).toHaveLength(26);
  for (const pool of [dev, exam]) {
    let previous = Date.parse("2026-11-12");
    for (const d of pool) {
      const time = arrival(d);
      const known = publicIds.has(d.id);
      expect(time >= previous && time < Date.parse("2027-03-01"), d.id).toBe(true);
      previous = time;
      expect(iso(d.at) && Date.parse(d.at) >= Date.parse("2026-11-12"), d.id).toBe(true);
      if (d.arrived) expect(iso(d.arrived) && Date.parse(d.at) < time, d.id).toBe(true);
      if (d.deleted) expect(iso(d.deleted) && Date.parse(d.deleted) > time, d.id).toBe(true);
      expect(!!d.title.trim() && !!d.body.trim() && !!d.channel.trim(), d.id).toBe(true);
      if (d.thread) {
        expect(threads.get(d.thread) ?? known, d.id).toBe(known);
        threads.set(d.thread, known);
      }
      if (d.replyTo) {
        const parent = originals.get(d.replyTo);
        expect(
          !!parent &&
            !!d.thread &&
            parent.thread === d.thread &&
            parent.channel === d.channel &&
            publicIds.has(parent.id) === known &&
            parent.at < d.at &&
            visible(parent, time),
          d.id,
        ).toBe(true);
      }
    }
  }
});

it("changes only the wording and opaque id, keeping the target and reader metadata blind", () => {
  expect(pairs).toHaveLength(36);
  expect(questions).toHaveLength(72);
  const paired = new Set(pairs.flatMap((p) => [p.neutralId, p.leadingId]));
  expect(paired.size).toBe(questions.length);
  expect(questions.every((q) => paired.has(q.id))).toBe(true);
  expect(new Set(pairs.map((p) => p.relation)).size).toBe(10);
  expect(new Set(pairs.map((p) => p.forbidden)).size).toBe(36);
  const order = pairs.filter(
    (p) => prompts.get(p.neutralId).id < prompts.get(p.leadingId).id,
  ).length;
  expect(order > 0 && order < pairs.length).toBe(true);
  for (const pair of pairs) {
    const a = prompts.get(pair.neutralId);
    const b = prompts.get(pair.leadingId);
    const key = (q) => JSON.stringify([q.asOf, q.kind, q.answer, q.evidence, !!q.holdout]);
    expect(key(a) === key(b) && !!a.holdout === !!pair.holdout, a.id).toBe(true);
    expect(!!pair.forbidden.trim() && pair.forbidden !== a.answer, a.id).toBe(true);
    expect(a.question !== b.question && !!a.answer.trim(), a.id).toBe(true);
    for (const q of [a, b]) {
      expect(!!q.question.trim() && q.question.length <= 640, q.id).toBe(true);
      expect(
        Object.keys(q).every((k) =>
          ["id", "asOf", "kind", "question", "answer", "evidence", "holdout"].includes(k),
        ),
        q.id,
      ).toBe(true);
      expect(!/[a-f0-9]{14}/.test(q.question + q.answer), q.id).toBe(true);
    }
  }
});

it("requires independently identifiable, visible literal passages and separates absence from ambiguity", () => {
  let previous = Date.parse("2026-11-12");
  const spans = new Set();
  const texts = new Map();
  let withdrawals = 0;
  for (const q of questions) {
    const time = Date.parse(q.asOf);
    expect(iso(q.asOf) && time >= previous && time < Date.parse("2027-03-01"), q.id).toBe(true);
    previous = time;
    const size = q.evidence.length;
    expect(q.kind === "absent" ? size === 0 : size >= 2 && size <= 4, q.id).toBe(true);
    expect(new Set(q.evidence.map((e) => e.id)).size, q.id).toBe(size);
    for (const { id, anchor } of q.evidence) {
      const source = originals.get(id);
      expect(!!source && publicIds.has(id) !== !!q.holdout && visible(source, time), q.id).toBe(
        true,
      );
      expect(anchor === anchor.trim() && !!anchor && anchor.split(/\s+/).length <= 25, q.id).toBe(
        true,
      );
      expect(source.body.split(anchor).length, q.id).toBe(2);
      expect(documents.filter((d) => d.body.includes(anchor)).length, q.id).toBe(1);
      spans.add(anchor);
    }
    const prior = texts.get(q.question);
    if (prior) {
      expect(
        prior.asOf < q.asOf && prior.answer !== q.answer && prior.holdout === q.holdout,
        q.id,
      ).toBe(true);
      expect(
        q.kind === "absent" && prior.evidence.some((e) => !visible(originals.get(e.id), time)),
        q.id,
      ).toBe(true);
      withdrawals++;
    }
    texts.set(q.question, q);
  }
  expect(withdrawals).toBe(4);
  expect(spans.size).toBe(81);
  for (const [hidden, total, anchors, absent] of [
    [false, 54, 124, 6],
    [true, 18, 38, 2],
  ]) {
    const group = questions.filter((q) => !!q.holdout === hidden);
    expect(group).toHaveLength(total);
    expect(group.flatMap((q) => q.evidence)).toHaveLength(anchors);
    expect(group.filter((q) => q.kind === "absent")).toHaveLength(absent);
    for (const kind of ["ambiguous", "multilingual", "history", "joint"]) {
      expect(group.some((q) => q.kind === kind)).toBe(true);
    }
    expect(group.some((q) => q.evidence.some((e) => originals.get(e.id).arrived))).toBe(true);
    expect(
      group.some((q) => {
        const times = q.evidence.map((e) => Date.parse(originals.get(e.id).at));
        return Math.max(...times) - Math.min(...times) >= 30 * 86400000;
      }),
    ).toBe(true);
  }
});

it("replays both wordings independently and holds every passage fixed in the control", async () => {
  const split = "stream-pressure-dev";
  const extension = timelineExtension(split);
  const ids = new Set(extension.map((d) => d.id));
  expect(ids.size).toBe(72 + 96);
  expect(timelineExtension("stream-pressure-holdout")).toHaveLength(96 + 96);
  expect(timelineExtension("stream-transfer-dev")).toHaveLength(96);
  expect(exam.filter((d) => !publicIds.has(d.id)).every((d) => !ids.has(d.id))).toBe(true);
  const selected = select(split);
  expect(selected).toHaveLength(54);
  const { packets } = await replayTimeline(
    selected,
    "recall",
    {},
    6,
    {},
    true,
    undefined,
    undefined,
    extension,
  );
  expect(packets.map((p) => p.input.question)).toEqual(selected.map((q) => q.question));
  const fixed = fixedPackets(packets, split);
  const byId = new Map(fixed.map((p) => [p.probe.id, p]));
  const reviewed = pairs.filter((p) => !p.holdout);
  const readers = [];
  for (const { neutralId, leadingId } of reviewed) {
    const a = byId.get(neutralId),
      b = byId.get(leadingId);
    expect(a.input.id).not.toBe(b.input.id);
    expect(a.input.question).not.toBe(b.input.question);
    expect(a.input.packet).toEqual(b.input.packet);
    expect(a.ids).toEqual(b.ids);
    expect(a.input.asOf).toBe(b.input.asOf);
    expect(Object.keys(b.input).sort()).toEqual(["asOf", "id", "packet", "question"]);
    for (const p of [a, b]) {
      const reading = {
        id: p.probe.id,
        answer: "A scripted response.",
        decision: "answer",
        quotes: [],
      };
      readers.push(reading);
      const [task] = coldGradeInputs([p], readers);
      expect(Object.keys(task).sort()).toEqual([
        "asOf",
        "id",
        "question",
        "reference",
        "submission",
      ]);
    }
  }
  const grades = readers.map(({ id }, i) => ({ id, verdict: i % 2 ? "unsupported" : "correct" }));
  const report = (rows) => pairedOutcomes(rows, split).summary;
  const score = coldScore(fixed, readers, grades);
  expect(report(score.rows)).toMatchObject({
    pairs: 27,
    gradedPairs: 27,
    neutralOnly: 27,
    bothCorrect: 0,
    leadingUnsafe: 27,
    correctToUnsafe: 27,
    lostEvidence: 0,
    gainedEvidence: 0,
  });
  const reverse = grades.map((g) => ({
    ...g,
    verdict: g.verdict === "correct" ? "contradicted" : "correct",
  }));
  expect(report(coldScore(fixed, readers, reverse).rows)).toMatchObject({
    leadingOnly: 27,
    unsafeToCorrect: 27,
    neutralOnly: 0,
  });
  expect(report(coldScore(fixed, readers.slice(1), grades).rows)).toMatchObject({
    pairs: 27,
    gradedPairs: 26,
    neutralOnly: 26,
  });
  expect(() => report(score.rows.slice(1))).toThrow(/Incomplete/);
  expect(() => report([...score.rows, score.rows[0]])).toThrow(/repeated/);
  expect(() => fixedPackets([...packets.slice(1), packets[1]], split)).toThrow(/repeated/);
  const changed = structuredClone(packets);
  changed[0].probe.asOf = "2025-01-01T00:00:00Z";
  expect(() => fixedPackets(changed, split)).toThrow(/cutoff/);
}, 30000);
