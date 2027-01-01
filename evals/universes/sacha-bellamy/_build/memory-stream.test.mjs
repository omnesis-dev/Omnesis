// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { expect, it, vi } from "vitest";
import * as originals from "@omnesis/gateway/src/brain/knowledge/related-originals.js";
import { episodes } from "../../../brain-life/cases.ts";
import { inventory } from "../../../brain-life/history.ts";
import { probes } from "../../../brain-life/queries/index.ts";
import { expected } from "../../../brain-life/recall.mts";
import { database, populate } from "../../../brain-life/replay.mts";
import * as stream from "../../../brain-life/stream/index.ts";
import { streamGraph } from "../../../brain-life/stream-graph.mts";
import {
  questions,
  replayTimeline,
  timelineExtension,
} from "../../../brain-life/stream-replay.mts";

it("keeps every new longitudinal record and question outside development and the other exams", () => {
  const set = "stream-longitudinal-holdout";
  const development = timelineExtension("stream-pressure-dev");
  const full = timelineExtension(set);
  const unseen = new Set(full.slice(development.length).map((d) => d.id));
  expect(full.slice(0, development.length)).toEqual(development);
  expect(unseen.size).toBe(152);
  const held = questions(set);
  expect(held.length).toBe(100);
  expect(held.every((q) => q.holdout === true)).toBe(true);
  expect(held.flatMap((q) => q.evidence).length).toBe(278);
  const keys = new Set(held.map((q) => q.id));
  for (const split of [
    "stream-dev",
    "stream-holdout",
    "stream-transfer-dev",
    "stream-transfer-holdout",
    "stream-pressure-dev",
    "stream-pressure-holdout",
  ]) {
    expect(timelineExtension(split).some((d) => unseen.has(d.id))).toBe(false);
    expect(questions(split).some((q) => keys.has(q.id))).toBe(false);
  }
  expect(() => questions("stream-longitudinal-dev")).toThrow();
});

function visible(doc, now) {
  return (
    Date.parse(doc.arrived ?? doc.at) <= now && (!doc.deleted || now < Date.parse(doc.deleted))
  );
}

// Preserve the split even if the same fact is queried at multiple snapshots.
// Fail by id or count, without printing a held-out prompt or reference answer.
it("keeps the static and dated question banks complete with no shared evidence across splits", () => {
  const ids = new Set();
  const sources = [new Set(), new Set()];
  for (const [prefix, bank, sizes, anchors] of [
    ["", probes, [100, 28], 301],
    ["stream-", stream.streamQuestions, [87, 33], 238],
  ]) {
    let total = 0;
    const byQuestion = new Map();
    for (const [i, name] of ["dev", "holdout"].entries()) {
      const selected = questions(prefix + name);
      expect(selected.length).toBe(sizes[i]);
      expect(selected.map((p) => p.id)).toEqual(
        bank.filter((q) => !!q.holdout === !!i).map((q) => q.id),
      );
      for (const p of selected) {
        expect(ids.has(p.id), p.id).toBe(false);
        ids.add(p.id);
        expect(!!p.question.trim() && !!p.answer.trim(), p.id).toBe(true);
        expect(p.evidence.length === 0, p.id).toBe(p.kind === "absent");
        expect(byQuestion.get(p.question) ?? i, p.id).toBe(i);
        byQuestion.set(p.question, i);
        for (const { key, anchor } of p.evidence) {
          sources[i].add(key);
          expect(anchor.trim().length, p.id).toBeGreaterThan(0);
          total++;
        }
      }
    }
    expect(total).toBe(anchors);
  }
  expect(sources[0].intersection(sources[1]).size).toBe(0);
  expect(() => questions("stream")).toThrow(/Unknown/);
});

it("requires the visible records that connect names, locations and changes in the development stream", () => {
  const dev = questions("stream-dev");
  expect(dev.flatMap((p) => p.evidence)).toHaveLength(173);
  const docs = new Map(stream.streamDocuments.map((d) => [d.id, d]));
  for (const p of dev) {
    expect(new Set(p.evidence.map((e) => e.key)).size, p.id).toBe(p.evidence.length);
    for (const e of p.evidence) {
      const body = docs.get(e.key).body;
      expect(body.split(e.anchor).length, p.id).toBe(2);
    }
  }
  const titles = (id) =>
    dev.find((p) => p.id === id).evidence.map(({ key }) => docs.get(key).title);
  for (const id of ["068ed01dd996a3", "b45d284900960f", "a6eb2222da8485"])
    expect(titles(id)).toContain("A stop past the depot");
  expect(titles("4bbad784123f33").filter((title) => title === "Building group")).toHaveLength(2);
  expect(titles("6ceeec24e15f98")).toContain("Rafi");
  expect(titles("a6f56ba2f7082c")).toContain("Hose test");
  expect(titles("4cd44920bffe68")).toContain("Changement de salle de cours");
  expect(titles("2f85f7ff60e4d1")).toContain("Spec review");
});

it("resolves every static anchor to its actual episode body or native source row", () => {
  const db = database();
  try {
    const replay = populate(db, episodes, false);
    const native = new Map([...inventory()].map((d) => [d.id, d.body]));
    const read = db.prepare("SELECT content FROM documents WHERE id=?");
    for (const p of probes) {
      const resolved = expected(replay, p);
      expect(resolved.length, p.id).toBe(p.evidence.length);
      for (const [i, { id, anchor }] of resolved.entries()) {
        const { key, part } = p.evidence[i];
        expect(p.evidence[i].anchor === anchor, p.id).toBe(true);
        const body = part === "native" ? native.get(key) : read.get(id)?.content;
        expect(body?.includes(anchor), p.id).toBe(true);
        if (part === "native") expect(id, p.id).toBe(key);
        else expect(episodes.find((e) => e.key === key)?.[part] === body, p.id).toBe(true);
      }
    }
  } finally {
    db.close();
  }
}, 30000);

it("retains literal, visible support at each authored snapshot, including questions that lose their answer", () => {
  const docs = new Map(stream.streamDocuments.map((d) => [d.id, d]));
  expect(docs.size).toBe(232);
  expect(stream.streamDocuments.length).toBe(docs.size);
  expect(stream.streamDocuments.filter((d) => d.arrived).length).toBe(10);
  expect(stream.streamDocuments.filter((d) => d.deleted).length).toBe(8);
  let previous = 0;
  for (const doc of docs.values()) {
    for (const stamp of [doc.at, doc.arrived, doc.deleted]) {
      if (stamp !== undefined) expect(new Date(stamp).toISOString(), doc.id).toBe(stamp);
    }
    const arrival = Date.parse(doc.arrived ?? doc.at);
    expect(arrival, doc.id).toBeGreaterThanOrEqual(previous);
    if (doc.arrived) expect(arrival, doc.id).toBeGreaterThan(Date.parse(doc.at));
    if (doc.deleted) expect(Date.parse(doc.deleted), doc.id).toBeGreaterThan(arrival);
    if (doc.replyTo) {
      const parent = docs.get(doc.replyTo);
      expect(parent && parent.at < doc.at && parent.thread === doc.thread, doc.id).toBe(true);
    }
    previous = arrival;
  }
  previous = 0;
  const prior = new Map();
  let lost = 0,
    repeated = 0;
  for (const q of stream.streamQuestions) {
    const now = Date.parse(q.asOf);
    expect(new Date(now).toISOString(), q.id).toBe(q.asOf);
    expect(now, q.id).toBeGreaterThanOrEqual(previous);
    previous = now;
    for (const e of q.evidence) {
      const d = docs.get(e.id);
      expect(d && visible(d, now) && d.body.includes(e.anchor), q.id).toBe(true);
    }
    const earlier = prior.get(q.question);
    if (earlier) {
      repeated++;
      expect(earlier.asOf < q.asOf && earlier.answer !== q.answer, q.id).toBe(true);
      if (q.kind === "absent" && earlier.evidence.some((e) => !visible(docs.get(e.id), now)))
        lost++;
    }
    prior.set(q.question, q);
  }
  expect(repeated).toBe(30);
  expect(lost).toBe(4);
});

it("searches only the then-visible corpus, including unselected hits and exact arrival and deletion boundaries", async () => {
  // One deliberately unique search term avoids assertions about how well
  // natural-language questions rank. Reach the real FTS index at both edges.
  const marker = {
    id: "event-window",
    channel: "notes",
    title: "A rehearsal",
    body: "The paper marionette is named velvetthimble.",
    at: "2026-01-02T13:05:00.000Z",
    arrived: "2026-02-02T13:05:00.000Z",
    deleted: "2026-03-02T13:05:00.000Z",
  };
  const docs = [...stream.streamDocuments, marker];
  const byId = new Map(docs.map((d) => [d.id, d]));
  for (const d of inventory()) {
    if (/^\d{4}-\d{2}-\d{2}/u.test(d.at) && Number.isFinite(Date.parse(d.at))) byId.set(d.id, d);
  }
  const edges = [marker.arrived, marker.deleted]
    .flatMap((t) => [new Date(Date.parse(t) - 1).toISOString(), t])
    .map((asOf, i) => ({
      id: "edge-" + i,
      asOf,
      question: "velvetthimble",
      kind: "absent",
      answer: "",
      evidence: [],
    }));
  const ordered = [...questions("stream-dev"), ...questions("stream-holdout"), ...edges].sort(
    (a, b) => a.asOf.localeCompare(b.asOf),
  );
  const wrapper = vi.spyOn(stream, "streamDocuments", "get").mockReturnValue(docs);
  try {
    const { packets, added, removed } = await replayTimeline(ordered, "recall", {}, 3);
    const last = Date.parse(ordered.at(-1).asOf);
    expect(added).toBe(
      [...byId.values()].filter((d) => Date.parse(d.arrived ?? d.at) <= last).length,
    );
    expect(removed).toBe(9);
    expect(packets.length).toBe(ordered.length);
    const authored = new Map(stream.streamQuestions.map((q) => [q.id, q.evidence]));
    let unselected = 0;
    for (const [
      i,
      { hits, connections, lookups, ids, input, reachable, gold },
    ] of packets.entries()) {
      const p = ordered[i];
      expect(connections.length).toBeLessThanOrEqual(1);
      expect(connections.flat().length).toBeLessThanOrEqual(12);
      const candidates = new Set([...hits.flat(), ...connections.flat()]);
      const now = Date.parse(p.asOf);
      expect(input.id).toBe(p.id);
      expect(input.asOf).toBe(p.asOf);
      expect(input.question === p.question, p.id).toBe(true);
      expect(Object.keys(input).sort()).toEqual(["asOf", "id", "packet", "question"]);
      expect(hits.length).toBe(lookups.length);
      const required = authored.get(p.id) ?? [];
      expect(gold.length, p.id).toBe(required.length);
      for (const [j, { id, anchor }] of gold.entries()) {
        expect(required[j].id === id && required[j].anchor === anchor, p.id).toBe(true);
      }
      expect(reachable).toEqual(gold.map((e) => candidates.has(e.id)));
      for (const id of candidates) {
        const source = byId.get(id);
        expect(source && visible(source, now), p.id).toBe(true);
        if (!ids.includes(id)) unselected++;
      }
      expect(input.packet.length).toBe(ids.length);
      for (const [j, id] of ids.entries()) {
        const d = byId.get(id);
        const row = input.packet[j];
        expect(candidates.has(id), p.id).toBe(true);
        expect(row.length).toBe(4);
        expect(row[0]).toBe(String.fromCharCode(65 + j));
        expect(row[1] === d.at && row[2] === d.title && d.body.includes(row[3]), p.id).toBe(true);
      }
      if (edges.includes(p)) {
        const inWindow = p.asOf >= marker.arrived && p.asOf < marker.deleted;
        expect(candidates.has(marker.id), p.id).toBe(inWindow);
        expect(ids.includes(marker.id), p.id).toBe(inWindow);
      }
    }
    expect(unselected).toBeGreaterThan(0);
  } finally {
    wrapper.mockRestore();
  }
}, 30000);

it("uses the production deletion key for linked originals even before a withdrawn row is purged", async () => {
  const db = database();
  try {
    const graph = streamGraph(db);
    const insert = db.prepare(
      "INSERT INTO documents(id,source_id,content_hash,content,title) VALUES(?, 'paper', ?, 'Paper', 'Notes')",
    );
    for (const id of ["first", "second"]) {
      insert.run(id, id);
      graph.add({
        id,
        channel: "paper",
        thread: "notes",
        at: "2001-01-01",
        title: "Notes",
        body: "Paper",
      });
    }
    // Call the production reader directly. The interactive tool can recover
    // from a broken query by returning only the lexical hit.
    const peers = async () => (await graph.read(["first"])).map((p) => p.ref.documentId);
    expect(await peers()).toEqual(["second"]);
    const suppress = db.prepare(
      "INSERT INTO removed_documents(provider_id, source_id, external_id, stream_id, removed_at) " +
        "SELECT provider_id, source_id, external_id, ?, 1 FROM documents WHERE id='second'",
    );
    suppress.run("other");
    expect(await peers()).toEqual(["second"]);
    suppress.run("");
    expect(await peers()).toEqual([]);
    expect(await graph.read(["second"])).toEqual([]);
  } finally {
    db.close();
  }
});

it("stops a scored replay when the optional graph lookup fails behind an otherwise valid search", async () => {
  const instant = "2001-01-01T12:00:00.000Z";
  const doc = { id: "fold", at: instant, title: "Paper", body: "creasedpetal", channel: "craft" };
  const probe = { id: "lookup", asOf: instant, question: "creasedpetal", evidence: [] };
  const error = new Error("synthetic graph query failed");
  const read = vi.spyOn(originals, "relatedOriginals").mockImplementationOnce(() => {
    throw error;
  });
  try {
    await expect(
      replayTimeline([probe], "recall", {}, 3, {}, true, undefined, undefined, [doc]),
    ).rejects.toBe(error);
    expect(read).toHaveBeenCalledOnce();
  } finally {
    read.mockRestore();
  }
});

it("resolves threads at arrival regardless of omitted or repeated replay cutoffs", async () => {
  const start = "2001-01-01T12:00:00.000Z";
  const middle = "2001-01-02T12:00:00.000Z";
  const cutoff = "2001-01-03T12:00:00.000Z";
  const later = "2001-01-04T12:00:00.000Z";
  const shared = { channel: "craft", title: "Paper flowers", body: "Cut the petals." };
  function thread(tag, arrival) {
    const d = { ...shared, thread: tag };
    return [
      { ...d, id: tag + "-parent", at: start, deleted: cutoff },
      { ...d, id: tag + "-survivor", at: middle },
      // Sorted before the new reply, but never visible. Even a temporary
      // insertion could take the surviving record's unresolved thread edge.
      { ...d, id: tag + "-empty", at: arrival, deleted: arrival },
      {
        ...d,
        id: tag + "-reply",
        at: middle,
        arrived: arrival,
        replyTo: tag + "-parent",
        body: tag,
      },
    ];
  }
  const same = "goldfoilpetal";
  const after = "silverfoilpetal";
  const docs = [...thread(same, cutoff), ...thread(after, later)];
  const wrapper = vi.spyOn(stream, "streamDocuments", "get").mockReturnValue(docs);
  try {
    const probe = (asOf, question) => ({ id: question + asOf, asOf, question, evidence: [] });
    const final = [probe(later, same), probe(later, after)];
    const sparse = await replayTimeline(final, "recall", {}, 3);
    const dense = await replayTimeline(
      [probe(middle, same), probe(cutoff, same), probe(cutoff, same), ...final],
      "recall",
      {},
      3,
    );
    expect(dense.added).toBe(sparse.added);
    expect(dense.removed).toBe(sparse.removed);
    expect(dense.removed).toBe(4);
    expect(dense.packets[0].ids).toEqual([]);
    for (const packet of [...dense.packets.slice(1), ...sparse.packets]) {
      const tag = packet.probe.question;
      expect(packet.hits).toEqual([[tag + "-reply"]]);
      expect(packet.connections).toEqual([[tag + "-survivor"]]);
      expect(packet.ids).toEqual([tag + "-reply", tag + "-survivor"]);
    }
  } finally {
    wrapper.mockRestore();
  }
}, 30000);

it.each([
  ["unknown", "visible"],
  ["note", "typo"],
  ["note", ""],
])("detects an unavailable gold anchor before crediting a miss (%s, %s)", async (key, anchor) => {
  const at = "2001-05-19T12:00:00.000Z";
  const entry = {
    id: "note",
    channel: "study",
    at,
    title: "Schedule",
    body: "Only this date is visible.",
  };
  const input = {
    id: "availability",
    asOf: at,
    question: "different query",
    evidence: [{ part: "native", key, anchor }],
  };
  await expect(
    replayTimeline([input], "recall", {}, 3, {}, true, undefined, undefined, [entry]),
  ).rejects.toThrow("Snapshot visibility failed");
});
