// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createHash } from "node:crypto";
import { expect, it } from "vitest";
import { production } from "../../../brain-life/production.mts";
import { replayTimeline } from "../../../brain-life/stream-replay.mts";
import { retrieve } from "../../../brain-life/recall.mts";
import { database, populate } from "../../../brain-life/replay.mts";

const at = "2026-02-04T12:00:00Z";
const arrived = "2026-02-06T12:00:00Z";
const deleted = "2026-02-08T12:00:00Z";
const row = (id, body) => ({ id, at, title: "Field notes", channel: "journal", body });
const lookup = async (engine, query) =>
  (await engine.port.search({ query, limit: 8, originalsOnly: true })).results;

it("runs the real timeline through both selectors and enforces the same changing cutoff", async () => {
  const moments = [1, 2, 3].map((day) => "2001-05-0" + day + "T08:00:00.000Z");
  const extension = [
    { ...row("early", "The squirrel lodge stores flags."), at: moments[0], deleted: moments[2] },
    { ...row("late", "The squirrel lodge stores paddles."), at: moments[0], arrived: moments[1] },
  ];
  const probes = moments.map((asOf, i) => ({
    asOf,
    id: "q" + i,
    question: "squirrel lodge",
    evidence: [{ key: i ? "late" : "early", part: "native", anchor: "squirrel lodge" }],
  }));
  const { direct, packets, production } = await replayTimeline(
    probes,
    "gateway-pair",
    {},
    5,
    {},
    true,
    undefined,
    undefined,
    extension,
  );
  for (const series of [direct, packets]) {
    expect(series.map((p) => p.ids.slice().sort())).toEqual([
      ["early"],
      ["early", "late"],
      ["late"],
    ]);
    expect(series.every((p) => p.ranks[0] > 0)).toBe(true);
  }
  expect(production.searches).toBe(6);
  expect(production.builds).toBe(3);
});

it("indexes arrivals and tombstones at the exact instant while retaining source time and chunk matches", async () => {
  const engine = production();
  const old = { ...row("a", "The fig tree needs pruning."), deleted };
  const late = {
    ...row("b", "Birch leaves. ".repeat(250) + "Nightingale on the fence."),
    arrived,
  };
  try {
    await engine.advance(Date.parse(arrived) - 1, [old], []);
    expect(await lookup(engine, "nightingale")).toEqual([]);
    await engine.advance(Date.parse(arrived), [late], []);
    expect(await lookup(engine, "nightingale")).toMatchObject([
      { documentId: late.id, ts: Date.parse(at), snippet: expect.stringContaining("Nightingale") },
    ]);
    expect(engine.stats().chunks).toBeGreaterThan(2);
    await engine.advance(Date.parse(deleted) - 1, [], []);
    expect((await lookup(engine, "pruning")).map((r) => r.documentId)).toEqual([old.id]);
    expect(engine.stats().builds).toBe(2);
    await engine.advance(Date.parse(deleted), [], [old]);
    expect(await lookup(engine, "pruning")).toEqual([]);
    expect(engine.stats()).toMatchObject({ documents: 1, builds: 3, searches: 4 });
    expect(engine.stats().peakRankerBytes).toBeGreaterThan(0);
  } finally {
    await engine.close();
  }
});

it("matches a fresh index when expired records had skewed document frequencies", async () => {
  const engine = production();
  const clean = production();
  const current = [
    row("a", "Osprey by the river"),
    row("b", "Juniper by the river"),
    ...Array.from({ length: 4 }, (_, i) => row("j" + i, "Juniper near the bridge " + i)),
    ...Array.from({ length: 12 }, (_, i) => row("c" + i, "Flowers near the trail " + i)),
  ];
  const gone = Array.from({ length: 12 }, (_, i) => ({
    ...row("o" + i, "Osprey nest " + i),
    deleted,
  }));
  const query = "osprey juniper";
  try {
    await engine.advance(Date.parse(at), [...current, ...gone], []);
    const before = await lookup(engine, query);
    await engine.advance(Date.parse(deleted), [], gone);
    await clean.advance(Date.parse(deleted), current, []);
    const after = await lookup(engine, query);
    expect(after).toEqual(await lookup(clean, query));
    // The former first choice still exists. Filtering stale hits after
    // ranking, instead of rebuilding frequencies, would keep it on top.
    expect(after.map((r) => r.documentId)).toContain(before[0].documentId);
    expect(after[0].documentId).not.toBe(before[0].documentId);
    expect(engine.stats()).toMatchObject({ documents: current.length, chunks: current.length });
  } finally {
    await Promise.all([engine.close(), clean.close()]);
  }
});

it("returns original ids through direct and owner recall with verifiable read receipts and an empty shelf", async () => {
  const db = database();
  const engine = production();
  try {
    const replay = populate(db, [], false);
    const doc = row("notebook/days/44", "The blue shed has a new sundial.");
    const probe = {
      id: "q",
      question: "Where is the new sundial?",
      asOf: arrived,
      evidence: [{ key: doc.id, part: "native", anchor: "blue shed" }],
    };
    db.prepare("INSERT INTO documents VALUES(?,?,?,?,?,?,?)").run(
      doc.id,
      doc.channel,
      createHash("sha256").update(doc.body).digest("hex"),
      doc.body,
      doc.title,
      doc.at,
      doc.at,
    );
    await engine.advance(Date.parse(arrived), [doc], []);
    for (const strategy of ["direct", "recall"]) {
      const [packet] = await retrieve(db, replay, [probe], strategy, {}, 4, engine.port);
      expect(packet.hits.flat()).toContain(doc.id);
      expect(packet.ids).toEqual([doc.id]);
      expect(packet.ranks).toEqual([1]);
      expect(packet.input.packet[0][3]).toBe(doc.body);
    }
  } finally {
    await engine.close();
    db.close();
  }
});

it("handles an empty cutoff and a short-lived record between questions, refusing invalid windows", async () => {
  const expired = { ...row("a", "Ginkgo in the courtyard."), arrived, deleted };
  const engine = production();
  try {
    await engine.advance(Date.parse(at), [], []);
    await engine.advance(Date.parse(deleted), [expired], [expired]);
    expect(await lookup(engine, "ginkgo")).toEqual([]);
    expect(engine.stats()).toMatchObject({ documents: 0, chunks: 0 });
    await expect(engine.advance(Date.parse(at), [], [])).rejects.toThrow();
  } finally {
    await engine.close();
  }
  await expect(lookup(engine, "ginkgo")).rejects.toThrow();
  for (const [time, added, removed] of [
    [at, [expired], []],
    [arrived, [{ ...expired, at: "invalid" }], []],
    [arrived, [expired, expired], []],
    [arrived, [expired], [expired]],
    [deleted, [], [expired]],
    [deleted, [expired], []],
  ]) {
    const invalid = production();
    try {
      await expect(invalid.advance(Date.parse(time), added, removed)).rejects.toThrow();
      await expect(lookup(invalid, "ginkgo")).rejects.toThrow();
    } finally {
      await invalid.close();
    }
  }
});

it("keeps readers on one snapshot, honors cancellation and refuses unsupported filters", async () => {
  const engine = production();
  const q = { query: "rosemary" };
  try {
    await engine.advance(Date.parse(at), [row("a", "Rosemary along the path")], []);
    const pending = engine.port.search(q);
    await expect(engine.advance(Date.parse(arrived), [], [])).rejects.toThrow();
    expect((await pending).results).toHaveLength(1);
    await expect(engine.port.search(q, AbortSignal.abort())).rejects.toThrow();
    await expect(engine.port.search({ ...q, filters: { sourceIds: ["other"] } })).rejects.toThrow();
    await engine.advance(Date.parse(arrived), [], []);
  } finally {
    await engine.close();
  }
});

it("moves the relative-time window even if no records changed and the ranker was reused", async () => {
  const engine = production();
  const earlier = { ...row("a", "Workshop at the garden"), at: "2026-02-03T12:00:00Z" };
  const later = row("b", "Workshop at the gallery");
  try {
    await engine.advance(Date.parse(at), [earlier, later], []);
    expect((await lookup(engine, "workshop yesterday"))[0].documentId).toBe(earlier.id);
    await engine.advance(Date.parse("2026-02-05T12:00:00Z"), [], []);
    expect((await lookup(engine, "workshop yesterday"))[0].documentId).toBe(later.id);
    expect(engine.stats().builds).toBe(1);
  } finally {
    await engine.close();
  }
});
