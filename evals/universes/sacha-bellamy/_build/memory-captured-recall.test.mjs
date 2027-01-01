// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { expect, it, onTestFinished, vi } from "vitest";
import { modelResult } from "@omnesis/agent/src/cited-reply.js";
import { LexicalIndex } from "@omnesis/gateway/src/search/lexical-index.js";
import { digest, readOpenings } from "../../../brain-life/captured-recall-input.mts";
import { report } from "../../../brain-life/captured-recall-report.mts";
import { reader, replay } from "../../../brain-life/captured-recall-search.mts";
import { production } from "../../../brain-life/production.mts";
import { MAX_ROUNDS, MODEL } from "../../../brain-life/dialogue-protocol.mts";

const at = "2026-10-01T11:00:00.000Z";
const rows = ["left", "right", "old", "wrong"].map((id, i) => ({
  id,
  title: "Paint bucket",
  content: "Marker " + id + " on the lid",
  created: new Date(Date.parse(at) - 86400000 * (4 - i)).toISOString(),
  updated: at,
}));
const args = { question: "What colour is the lid?", subjects: ["paint bucket"], limit: 2 };
const key = {
  id: "q001",
  kind: "history",
  question: "Which lid?",
  gold: [
    { id: "right", anchor: "Marker right" },
    { id: "left", anchor: "left" },
    { id: "left", anchor: "lid" },
  ],
};
const evaluation = {
  wrongOption: ["wrong"],
  superseded: ["old"],
  branches: [[key.gold[0]], [key.gold[1]]],
};
const read = (id) => ({ id, body: rows.find((r) => r.id === id).content });

function capture(survey = false) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "opening-replay-")));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const write = (name, value) =>
    writeFileSync(join(root, name + ".json"), JSON.stringify(value), { mode: 0o600 });
  const pool = { split: "dev", rows, probes: [key], openings: new Map([[key.id, evaluation]]) };
  const manifest = {
    format: 5,
    protocol: "owner-delivery-v1",
    capture: digest("version"),
    runId: "bc0e8e70-68bf-4eb2-8f34-109466a58882",
    mode: "live",
    model: MODEL,
    maxRounds: MAX_ROUNDS,
    split: "dev",
    pool: digest(rows),
    questions: digest(pool.probes),
    ids: [key.id],
  };
  write("dialogue", manifest);
  write(key.id + ".attempt", { id: key.id, at, run: digest(manifest), round: 1 });
  const tool = "knowledge_recall";
  const step = {
    tool,
    errors: [],
    args: survey ? { ...args, survey: true } : args,
    hits: survey ? ["left"] : [],
    reads: survey ? [] : [read("left"), read("wrong")],
  };
  const body = {
    id: key.id,
    kind: key.kind,
    mode: "live",
    question: key.question,
    rounds: [{ started: true, number: 1, outcome: tool, guardExit: 0 }],
    trace: {
      steps: [
        step,
        { tool: "search_many", args: {}, hits: Array(30).fill("old"), reads: [], errors: [] },
      ],
    },
  };
  const hash = digest([manifest, body]);
  write(key.id + ".result", { ...body, hash });
  return { root, write, load: (dir = root) => readOpenings(dir, pool), manifest, body, hash };
}

it("refuses a capture reached through a symlinked parent, as the temp directory is on macOS", () => {
  const { root, load } = capture();
  const links = realpathSync(mkdtempSync(join(tmpdir(), "opening-link-")));
  onTestFinished(() => rmSync(links, { recursive: true, force: true }));
  symlinkSync(dirname(root), join(links, "tmp"));
  expect(() => load(join(links, "tmp", basename(root)))).toThrow(
    "Expected private scratch outside the checkout",
  );
  expect(load().openings).toHaveLength(1);
});

it("binds the delivered opening to the exact development journal and ignores later searches", () => {
  const { write, load, manifest, body, hash } = capture();
  const { call } = load().openings[0];
  expect(call).toEqual({ id: key.id, at, args });
  expect(call.args).not.toHaveProperty("survey");
  write("dialogue", { ...manifest, split: "reserved" });
  expect(load).toThrow("Unmatched development");
  write("dialogue", manifest);
  body.trace.steps[0].args = { ...args, limit: 1 };
  write(key.id + ".result", { ...body, hash });
  expect(load).toThrow("foreign receipt");
  write(key.id + ".attempt", { id: key.id, at, run: digest("other"), round: 1 });
  write(key.id + ".result", { ...body, hash: digest([manifest, body]) });
  expect(load).toThrow("foreign receipt");
});

it("keeps literal subject searches, returned direct excerpts and survey-only reads distinct", async () => {
  const search = vi.fn(async ({ query }) => ({
    query,
    durationMs: 1,
    results: rows.slice(0, 2).map((r) => ({
      documentId: r.id,
      sourceId: "synthetic:brain-life",
      sourceType: "synthetic",
      title: r.title,
      snippet: r.content,
    })),
  }));
  const run = reader(rows, { search });
  const direct = await run({ id: key.id, at, args: { ...args, limit: 1 } });
  expect(direct.reads).toHaveLength(1);
  expect(direct.reads[0]).toEqual(read(direct.reads[0].id));
  expect(direct.hits).toEqual([]);
  expect(search.mock.calls.slice(0, 2).map(([q]) => q.query)).toEqual([
    args.question,
    ...args.subjects,
  ]);
  for (const [q] of search.mock.calls)
    expect(q).toMatchObject({ literal: true, originalsOnly: true, timeZone: "UTC", limit: 16 });
  const survey = await run({ id: key.id, at, args: { ...args, limit: 1, survey: true } });
  expect(survey.reads).toEqual([]);
  expect(survey.hits.sort()).toEqual(["left", "right"]);
  const leads = await run({ id: key.id, at, args: { ...args, limit: 1, includeLeads: true } });
  expect(leads.reads).toEqual(direct.reads);
  expect(leads.hits).toHaveLength(1);
  expect([...leads.hits, leads.reads[0].id].sort()).toEqual(["left", "right"]);
});

it("preserves the fixture ID tie-break and the search order through aliasing", async () => {
  // The third hit earns two overlap points for its body, tying the first.
  const tied = ["zulu", "middle", "alpha"].map((id, index) => ({
    ...rows[0],
    id,
    content: index === 2 ? "Cobalt" : "Ink",
  }));
  const results = tied.map(({ id, title, content }) => ({
    documentId: id,
    sourceId: "synthetic:brain-life",
    sourceType: "synthetic",
    title,
    snippet: content,
  }));
  const run = reader(tied, { search: async ({ query }) => ({ query, durationMs: 1, results }) });
  for (const includeLeads of [false, true]) {
    const replayed = await run({
      id: key.id,
      at,
      args: { question: "Cobalt", limit: 1, includeLeads },
    });
    expect(replayed.lookups).toEqual([["zulu", "middle", "alpha"]]);
    expect(replayed.reads).toEqual([{ id: "alpha", body: "Cobalt" }]);
    expect(replayed.hits).toEqual(includeLeads ? ["zulu", "middle"] : []);
  }
  expect(results.map((r) => r.documentId)).toEqual(["zulu", "middle", "alpha"]);
});

it.each([
  ["UTC-labelled snippets", "2026-06-05T17:28:00Z ".repeat(9), 6],
  ["the eighth UUID-width alternative", '"'.repeat(110), 8],
])("counts only model-visible replay leads and bytes for %s", async (_, content, shortCount) => {
  const slots = Array.from({ length: 9 }, (_, i) => ({
    ...rows[0],
    id: "slot-" + i,
    title: ("Rota window " + i).padEnd(96, "."),
    created: at,
    content,
  }));
  const results = slots.map(({ id, title, content, created }) => ({
    documentId: id,
    sourceId: "synthetic:brain-life",
    sourceType: "synthetic",
    title,
    snippet: content,
    ts: Date.parse(created),
  }));
  const run = reader(slots, { search: async ({ query }) => ({ query, durationMs: 1, results }) });
  const replayed = await run({
    id: key.id,
    at,
    args: {
      question: "Which rota window?",
      limit: 1,
      includeLeads: true,
    },
  });
  expect(replayed.reads).toHaveLength(1);
  const unopened = results.filter((hit) => hit.documentId !== replayed.reads[0].id);
  expect(unopened).toHaveLength(8);
  const project = (hits) =>
    JSON.parse(modelResult({ kind: "document.batch", items: [], unopened: hits }, "UTC")).unopened;
  const shown = project(
    unopened.map((hit) => ({ ...hit, documentId: hit.documentId.padStart(36, "0") })),
  );
  expect(project(unopened)).toHaveLength(shortCount);
  expect(shown).toHaveLength(shortCount - 1);
  expect(shown[0].ts).toContain("UTC");
  expect(replayed.hits).toEqual(shown.map((hit) => hit.documentId.replace(/^0+/, "")));
  expect(replayed.previewBytes).toBe(
    shown.reduce((sum, hit) => sum + Buffer.byteLength(hit.snippet), 0),
  );
});

it("charges UUID-width IDs to the survey budget before converting hits back to fixture IDs", async () => {
  const cards = Array.from({ length: 24 }, (_, i) => ({
    ...rows[0],
    id: "card-" + i,
    title: ("Index card " + i).padEnd(96, "."),
    content: '"'.repeat(125),
  }));
  const hits = cards.map(({ id, title, content, created }) => ({
    documentId: id,
    sourceId: "synthetic:brain-life",
    sourceType: "synthetic",
    title,
    snippet: content,
    ts: Date.parse(created),
  }));
  expect(JSON.stringify(hits).length).toBeLessThan(12_000);
  const run = reader(cards, {
    search: async ({ query }) => ({
      query,
      durationMs: 1,
      results: query === "index" ? hits.slice(0, 12) : hits.slice(12),
    }),
  });
  const survey = await run({
    id: key.id,
    at,
    args: { question: "index", subjects: ["cards"], survey: true },
  });
  expect(survey.reads).toEqual([]);
  expect(new Set(survey.hits).size).toBe(23);
  expect(survey.hits.every((id) => cards.some((card) => card.id === id))).toBe(true);
});

it("separates ranking misses, clipped spans, competing options and receipt-level gains", () => {
  const data = capture().load();
  const replay = new Map([
    [
      key.id,
      {
        lookups: [["right", "old"], ["left"]],
        hits: [],
        reads: [{ id: "right", body: "Marker" }, read("old")],
        previewBytes: 0,
      },
    ],
  ]);
  const initial = report(data, replay);
  expect(initial.summary.before).toMatchObject({ earlyWithoutLate: 1, wrongAhead: 0 });
  expect(initial.summary.after).toMatchObject({ lateWithoutEarly: 1, supersededAhead: 0 });
  expect(initial.rows[0]).toMatchObject({
    chronology: [{ id: "left" }, { id: "right" }],
    ranks: [
      [0, 1],
      [1, 0],
    ],
    unreachable: [],
    notSelected: ["left"],
    change: {
      surfaced: { gained: ["right"], lost: ["left"] },
      anchors: { gained: [], lost: ["2", "3"] },
      wrongOption: { lost: ["wrong"] },
      superseded: { gained: ["old"] },
    },
  });
  expect(JSON.stringify(initial)).not.toMatch(/Marker|paint bucket|Which lid|colour/);
  const next = new Map([
    [
      key.id,
      {
        lookups: [["left", "right"]],
        hits: [],
        reads: [read("left"), read("right")],
        previewBytes: 0,
      },
    ],
  ]);
  const paired = report(data, next, JSON.parse(JSON.stringify(initial)));
  expect(paired.summary.offlineDelta).toMatchObject({
    searches: -1,
    candidates: -1,
    notSelected: -1,
    unreachable: 0,
  });
  expect(paired.summary.after).toMatchObject({ allAnchors: 1, bothEnds: 1, bothBranchesRead: 1 });
  expect(paired.rows[0].change.anchors.gained).toEqual(["1", "2", "3"]);
  expect(paired.rows[0].change.surfaced.gained).toEqual(["left"]);
  expect(() => report({ ...data, input: digest("changed") }, next, initial)).toThrow("Unpaired");
  initial.rows[0].after.ranked.reverse();
  expect(() => report(data, next, initial)).toThrow("Unpaired");
});

it("scores only surfaced originals for a successful survey", () => {
  const data = capture(true).load();
  const replay = new Map([
    [
      key.id,
      { lookups: [["left", "right"]], hits: ["right", "left"], reads: [], previewBytes: 17 },
    ],
  ]);
  expect(report(data, replay).byMode.survey.after).toMatchObject({
    allSurfaced: 1,
    allOpened: 0,
    anchors: 0,
    bothBranchesSurfaced: 1,
    bothBranchesRead: 0,
  });
});

it("loads a fresh dialogue from the startup delta while keeping rebuilt comparisons separate", async () => {
  const build = vi.spyOn(LexicalIndex, "build");
  onTestFinished(() => build.mockRestore());
  const data = capture().load();
  const calls = [
    data.openings[0].call,
    { id: "q002", at: "2026-10-02T11:00:00.000Z", args: { ...args, survey: true } },
  ];
  const startup = await replay(rows, calls, "startup");
  expect(build).toHaveBeenCalledTimes(1);
  expect(build.mock.results[0].value.data.docCount).toBe(0);
  expect(startup.get("q001").reads).toHaveLength(2);
  expect(startup.get("q002").hits).toHaveLength(rows.length);
  const rebuilt = await replay(rows, [calls[0]], "rebuilt");
  expect(build).toHaveBeenCalledTimes(2);
  expect(build.mock.results[1].value.data.docCount).toBe(rows.length);
  const previous = report(data, rebuilt, undefined, "rebuilt");
  expect(() => report(data, rebuilt, previous, "startup")).toThrow("Unpaired");
  const { profile, hash, ...legacy } = previous;
  expect(profile).toBe("rebuilt");
  const v1 = { ...legacy, hash: digest(legacy) };
  expect(report(data, rebuilt, v1, "rebuilt").summary.rankingChanges).toBe(0);
  expect(() => report(data, rebuilt, v1, "startup")).toThrow("Unpaired");
});

it("never reuses a startup index across corpus changes", async () => {
  const engine = production("startup");
  const now = Date.parse(at);
  const record = {
    id: "source",
    title: "Inventory",
    body: "Cobalt pigment",
    channel: "synthetic",
    at,
  };
  try {
    await engine.advance(now, [record], []);
    await expect(
      engine.advance(
        now + 1,
        [{ ...record, id: "revision", at: new Date(now + 1).toISOString() }],
        [],
      ),
    ).rejects.toThrow("one static ingestion");
  } finally {
    await engine.close();
  }
});
