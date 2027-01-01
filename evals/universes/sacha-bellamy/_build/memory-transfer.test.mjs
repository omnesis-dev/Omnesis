// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { isDeepStrictEqual } from "node:util";
import { expect, it, vi } from "vitest";
import { inventory } from "../../../brain-life/history.ts";
import { semanticDocuments } from "../../../brain-life/semantic.mts";
import { streamDocuments, streamQuestions } from "../../../brain-life/stream/index.ts";
import { questions, replayTimeline } from "../../../brain-life/stream-replay.mts";
import {
  transferDocuments,
  transferPool,
  transferQuestions,
} from "../../../brain-life/transfer/index.ts";
import { accountsDocuments } from "../../../brain-life/transfer/accounts.ts";
import { editionsDocuments } from "../../../brain-life/transfer/editions.ts";
import { readingsDocuments, readingsQuestions } from "../../../brain-life/transfer/readings.ts";
import { tripsDocuments } from "../../../brain-life/transfer/trips.ts";
import { yardDocuments } from "../../../brain-life/transfer/yard.ts";

const dev = "stream-transfer-dev";
const exam = "stream-transfer-holdout";
const docs = new Map(transferDocuments.map((d) => [d.id, d]));
const sealed = new Set(readingsDocuments.map((d) => d.id));
const arrived = (d) => Date.parse(d.arrived ?? d.at);
const visible = (d, time) => arrived(d) <= time && (!d.deleted || time < Date.parse(d.deleted));
const day = 86_400_000;

// Only counts, booleans and opaque ids enter assertion diagnostics.
it("keeps the story split independent of the question selection in both document pools", () => {
  for (const name of ["dev", "holdout", "stream-dev", "stream-holdout"]) {
    expect(transferPool(name).length).toBe(0);
  }
  expect(() => transferPool("stream-transfer-missing")).toThrow(/Unknown/);
  expect(() => questions("stream-transfer-missing")).toThrow(/Unknown/);
  expect(sealed.size).toBe(24);
  // Pin even the abstentions, which have no evidence ids to reveal a wrong split.
  const heldIds = new Set(readingsQuestions.map((q) => q.id));
  expect(transferQuestions.every((q) => heldIds.has(q.id) === !!q.holdout)).toBe(true);
  for (const [split, n, count, anchors] of [
    [dev, 96, 60, 155],
    [exam, 120, 15, 40],
  ]) {
    const pool = transferPool(split);
    const expected = transferDocuments.filter((d) => split === exam || !sealed.has(d.id));
    expect(pool.length).toBe(n);
    expect(isDeepStrictEqual(pool, expected)).toBe(true);
    // Sample selection is offline. No cache, embedder or model is involved.
    const rows = [...streamDocuments, ...pool];
    const sample = semanticDocuments(rows.length, pool);
    expect(sample.length).toBe(rows.length);
    expect(sample.every((d, i) => d.id === rows[i].id)).toBe(true);
    expect(() => semanticDocuments(rows.length - 1, pool)).toThrow(/retain/);
    const selected = questions(split);
    const authored = transferQuestions.filter((q) => !!q.holdout === (split === exam));
    expect(selected.length).toBe(count);
    expect(authored.length).toBe(count);
    expect(selected.flatMap((p) => p.evidence).length).toBe(anchors);
    for (const [i, p] of selected.entries()) {
      const q = authored[i];
      expect(
        p.id === q.id &&
          p.asOf === q.asOf &&
          p.kind === q.kind &&
          p.question === q.question &&
          p.answer === q.answer,
        q.id,
      ).toBe(true);
      expect(p.evidence.length, q.id).toBe(q.evidence.length);
      expect(
        p.evidence.every(
          (e, j) =>
            e.part === "native" && e.key === q.evidence[j].id && e.anchor === q.evidence[j].anchor,
        ),
        q.id,
      ).toBe(true);
    }
  }
});

it("seals a new distraction even when no held-out answer cites it", async () => {
  vi.resetModules();
  const extra = {
    id: "uncited",
    at: "2026-05-02T15:00:00.000Z",
    channel: "chat",
    title: "Opening",
    body: "There are enough benches for everyone.",
  };
  vi.doMock("../../../brain-life/transfer/readings.ts", () => ({
    readingsDocuments: [extra],
    readingsQuestions: [],
  }));
  try {
    const isolated = await import("../../../brain-life/transfer/index.ts");
    expect(isolated.transferPool(dev).some((d) => d.id === extra.id)).toBe(false);
    expect(isolated.transferPool(exam).some((d) => d.id === extra.id)).toBe(true);
  } finally {
    vi.doUnmock("../../../brain-life/transfer/readings.ts");
    vi.resetModules();
  }
});

it("advances the older timeline by arrival and never joins a reply or thread across splits", () => {
  const seen = new Set([...streamDocuments, ...streamQuestions].map((row) => row.id));
  const oldThreads = new Set(streamDocuments.map((d) => d.thread));
  const threads = new Map();
  let previous = Math.max(...streamDocuments.map(arrived));
  expect(docs.size).toBe(120);
  expect(transferDocuments.filter((d) => d.arrived).length).toBe(9);
  expect(transferDocuments.filter((d) => d.deleted).length).toBe(5);
  expect(transferDocuments.filter((d) => d.replyTo).length).toBe(9);
  expect(new Set(transferDocuments.map((d) => d.channel)).size).toBeGreaterThanOrEqual(7);
  expect(new Set(transferDocuments.map((d) => d.body)).size).toBe(120);
  for (const d of transferDocuments) {
    const time = arrived(d);
    for (const s of [d.at, d.arrived, d.deleted])
      if (s !== undefined) expect(new Date(s).toISOString() === s, d.id).toBe(true);
    expect(time, d.id).toBeGreaterThanOrEqual(previous);
    if (d.arrived) expect(time, d.id).toBeGreaterThan(Date.parse(d.at));
    if (d.deleted) expect(Date.parse(d.deleted), d.id).toBeGreaterThan(time);
    previous = time;
    expect(!seen.has(d.id) && /^[a-f0-9]{14}$/.test(d.id), d.id).toBe(true);
    seen.add(d.id);
    if (d.thread) {
      expect(oldThreads.has(d.thread), d.id).toBe(false);
      expect(threads.get(d.thread) ?? sealed.has(d.id), d.id).toBe(sealed.has(d.id));
      threads.set(d.thread, sealed.has(d.id));
    }
    if (d.replyTo) {
      const parent = docs.get(d.replyTo);
      expect(
        !!parent &&
          !!d.thread &&
          parent.thread === d.thread &&
          parent.at < d.at &&
          visible(parent, time),
        d.id,
      ).toBe(true);
    }
  }
  for (const q of transferQuestions) {
    expect(!seen.has(q.id) && /^[a-f0-9]{14}$/.test(q.id), q.id).toBe(true);
    seen.add(q.id);
  }
});

it("requires then-visible passages across stories and months, including corrections and lost answers", () => {
  const arcs = new Map(
    [
      accountsDocuments,
      editionsDocuments,
      readingsDocuments,
      tripsDocuments,
      yardDocuments,
    ].flatMap((rows, i) => rows.map((d) => [d.id, i])),
  );
  const prior = new Map();
  expect(arcs.size).toBe(docs.size);
  const sizes = [0, 0, 0, 0, 0, 0];
  let previous = Date.parse(streamQuestions.at(-1).asOf);
  let cross = 0,
    month = 0,
    quarter = 0,
    repeats = 0,
    lost = 0;
  for (const q of transferQuestions) {
    const time = Date.parse(q.asOf);
    expect(new Date(time).toISOString() === q.asOf && time >= previous, q.id).toBe(true);
    previous = time;
    expect(!!q.question.trim() && !!q.answer.trim(), q.id).toBe(true);
    const n = q.evidence.length;
    expect(q.kind === "absent" ? n === 0 : n >= 2 && n <= 5, q.id).toBe(true);
    sizes[n]++;
    expect(new Set(q.evidence.map((e) => e.id)).size, q.id).toBe(n);
    const times = [];
    for (const { id, anchor } of q.evidence) {
      const d = docs.get(id);
      expect(!!d && sealed.has(id) === !!q.holdout && visible(d, time), q.id).toBe(true);
      expect(
        !!anchor.trim() && anchor.trim() === anchor && d.body.split(anchor).length === 2,
        q.id,
      ).toBe(true);
      times.push(Date.parse(d.at));
    }
    if (n) {
      const spread = Math.max(...times) - Math.min(...times);
      if (spread >= 30 * day) month++;
      if (spread >= 90 * day) quarter++;
      if (new Set(q.evidence.map((e) => arcs.get(e.id))).size > 1) cross++;
    }
    const old = prior.get(q.question);
    if (old) {
      repeats++;
      expect(
        old.asOf < q.asOf && old.answer !== q.answer && !!old.holdout === !!q.holdout,
        q.id,
      ).toBe(true);
      if (!n && old.evidence.some((e) => !visible(docs.get(e.id), time))) lost++;
    }
    prior.set(q.question, q);
  }
  expect(sizes).toEqual([8, 0, 25, 26, 13, 3]);
  expect({ cross, month, quarter, repeats, lost }).toEqual({
    cross: 13,
    month: 41,
    quarter: 22,
    repeats: 13,
    lost: 3,
  });
  expect(transferQuestions.filter((q) => q.kind === "ambiguous").length).toBe(2);
  expect(transferQuestions.filter((q) => q.kind === "multilingual").length).toBe(6);
});

// Single-word lookups isolate the index boundary from the quality of
// ranking the owner's ordinary questions. Keep both in the same replay.
it("joins the real streams without exposing corrections early or keeping withdrawn search hits", async () => {
  const selected = questions(dev);
  const extension = transferPool(dev);
  const correction = docs.get("00b87e98038fac");
  const landmark = docs.get("afd0d1fa00b95f");
  const before = (time) => new Date(Date.parse(time) - 1).toISOString();
  const control = (id, asOf, question) => ({
    id,
    asOf,
    question,
    answer: "",
    evidence: [],
    kind: "absent",
  });
  const probes = [
    ...selected,
    control("legacy", selected[0].asOf, "Apricot"),
    control("waiting", before(correction.arrived), "suffisent"),
    control("received", correction.arrived, "suffisent"),
    control("last", before(landmark.deleted), "scaffolding"),
    control("gone", landmark.deleted, "scaffolding"),
  ].sort((a, b) => a.asOf.localeCompare(b.asOf));
  const { added, removed, packets } = await replayTimeline(
    probes,
    "recall",
    {},
    4,
    {},
    true,
    undefined,
    undefined,
    extension,
  );
  const sources = new Map([...streamDocuments, ...extension].map((d) => [d.id, d]));
  for (const d of inventory()) {
    if (/^\d{4}-\d{2}-\d{2}/.test(d.at) && Number.isFinite(Date.parse(d.at))) sources.set(d.id, d);
  }
  const end = Date.parse(probes.at(-1).asOf);
  expect(added).toBe([...sources.values()].filter((d) => arrived(d) <= end).length);
  expect(removed).toBe(
    [...sources.values()].filter((d) => d.deleted && Date.parse(d.deleted) <= end).length,
  );
  expect(packets.length).toBe(probes.length);
  for (const [i, packet] of packets.entries()) {
    const { hits, connections, ids, input, gold } = packet;
    const p = probes[i];
    const clock = Date.parse(p.asOf);
    const candidates = new Set([...hits.flat(), ...connections.flat()]);
    for (const id of candidates) {
      const source = sources.get(id);
      expect(!!source && visible(source, clock), p.id).toBe(true);
    }
    expect(Object.keys(input).sort()).toEqual(["asOf", "id", "packet", "question"]);
    expect(input.id === p.id && input.question === p.question && input.asOf === p.asOf, p.id).toBe(
      true,
    );
    expect(ids.length).toBeLessThanOrEqual(4);
    expect(input.packet.length).toBe(ids.length);
    for (const [j, id] of ids.entries()) {
      const d = sources.get(id);
      const row = input.packet[j];
      expect(
        candidates.has(id) &&
          row.length === 4 &&
          row[0] === String.fromCharCode(65 + j) &&
          row[1] === d.at &&
          row[2] === d.title &&
          !!row[3] &&
          d.body.includes(row[3]),
        p.id,
      ).toBe(true);
    }
    expect(gold.length).toBe(p.evidence.length);
    expect(
      gold.every((e, j) => e.id === p.evidence[j].key && e.anchor === p.evidence[j].anchor),
      p.id,
    ).toBe(true);
  }
  const byId = new Map(packets.map((p) => [p.input.id, p]));
  const legacy = new Set(streamDocuments.map((d) => d.id));
  expect(
    byId
      .get("legacy")
      .hits.flat()
      .some((id) => legacy.has(id)),
  ).toBe(true);
  for (const [id, doc, expected] of [
    ["waiting", correction, false],
    ["received", correction, true],
    ["last", landmark, true],
    ["gone", landmark, false],
  ]) {
    const packet = byId.get(id);
    expect(packet.hits.flat().includes(doc.id), id).toBe(expected);
    expect(packet.ids.includes(doc.id), id).toBe(expected);
  }
  const early = byId.get("1ef4001c7e27b1");
  const late = byId.get("15bc57ebc3a8a8");
  expect(early.input.question === late.input.question).toBe(true);
  expect(early.input.asOf < correction.arrived && late.input.asOf === correction.arrived).toBe(
    true,
  );
  const evidence = (packet) => new Set(packet.gold.map((e) => e.id));
  expect(evidence(early).difference(evidence(late))).toEqual(new Set(["6b89a0f4182381"]));
  expect(evidence(late).difference(evidence(early))).toEqual(new Set([correction.id]));
  const known = byId.get("5971c981b2bef7");
  const missing = byId.get("49ffef1ebc265c");
  expect(
    known.input.question === missing.input.question && missing.input.asOf === landmark.deleted,
  ).toBe(true);
  expect(evidence(known).has(landmark.id)).toBe(true);
  expect(missing.probe.kind).toBe("absent");
  expect(missing.gold.length).toBe(0);
}, 30000);
