// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { resolve } from "node:path";
import { expect, it } from "vitest";
import { delivered } from "../../../brain-life/awareness/return-score.mts";
import { command, report, trials } from "../../../brain-life/companions/chat.mts";
import { budget, scriptedReader } from "../../../brain-life/companions/chat-gateway.mts";
import { action, evaluate, expected, key } from "../../../brain-life/companions/chat-score.mts";

const roster = trials();
const scene = roster.find((t) => t.episode.id === "kite").episode;
const search = (query, options = {}) =>
  action(
    JSON.stringify({
      next: { tool: "knowledge_recall", arguments: { question: query, ...options } },
    }),
    scene.question,
  );

it("requires explicit guarded owner chats outside CI and reserves complete rehearsal groups", () => {
  const path = resolve("private");
  expect(command(["dry", path], {}).n).toBe(4);
  expect(command(["dry", path, "25"], {}).n).toBe(100);
  const live = ["live", path, path, "100"];
  expect(command(live, {}).n).toBe(100);
  for (const bad of [
    live.slice(0, 2),
    ["live", path, "guard"],
    ["dry", path, "0"],
    [...live, "extra"],
    ["report", path, path],
  ])
    expect(() => command(bad, {})).toThrow();
  for (const env of [{ CI: "true" }, { VITEST: "1" }, { NODE_ENV: "test" }])
    expect(() => command(live, env)).toThrow();
  expect(roster.length).toBe(4 * 25);
  for (let i = 0; i < roster.length; i += 4) {
    const group = roster.slice(i, i + 4);
    expect(new Set(group.map((t) => t.episode.id)).size).toBe(1);
    expect(new Set(group.map((t) => [t.warm, t.revision].join("-"))).size).toBe(4);
    expect(group[0].revision).toBe(group[1].revision);
    expect(group[0].warm).not.toBe(group[1].warm);
  }
});

it("records actual action shape without persisting the question, including optional arguments", () => {
  const q = scene.question;
  const first = search(q);
  expect(first).toMatchObject({ exact: true, direct: true, usual: true });
  expect(search(q, { subjects: [q], includeLeads: null })).toMatchObject({
    exact: true,
    direct: true,
    usual: true,
  });
  expect(search(q, { limit: 3 })).toMatchObject({ exact: true, direct: true, usual: false });
  for (const extra of [
    { includeLeads: true },
    { survey: true },
    { subjects: ["others"] },
    { alreadyRead: ["r2"] },
  ])
    expect(search(q, extra)).toMatchObject({ exact: true, direct: false });
  expect(search(scene.followUp)).toMatchObject({ exact: false, direct: false });
  expect(JSON.stringify(first)).not.toContain(q);
});

it.each([false, true])("checks the search and both citation receipts (revision=%s)", (revision) => {
  const rows = revision ? [...scene.records, scene.correction] : scene.records;
  const book = new Map(rows.map(([, content], i) => ["doc-" + key(i), { id: key(i), content }]));
  const { facts } = expected(scene, revision);
  const annotations = facts.map(({ id }) => {
    const documentId = "doc-" + id;
    return { documentId, quote: book.get(documentId).content };
  });
  const opened = (...items) => ({
    kind: "document.batch",
    items: items.map(({ documentId, quote }) => ({
      kind: "document",
      ref: { documentId },
      document: { id: documentId, content: quote },
    })),
  });
  const history = [],
    shown = [];
  function next(latest) {
    const reads = latest && delivered(latest, book);
    const receipts = reads ? [...shown, reads] : shown;
    const { text } = scriptedReader(scene, revision, book, history, receipts, latest);
    if (reads) shown.push(reads);
    history.push(action(text, scene.question));
    return JSON.parse(text);
  }

  expect(next()).toMatchObject({
    tool: "knowledge_recall",
    arguments: { question: scene.question },
  });
  if (!revision) {
    expect(next(opened(annotations[0]))).toMatchObject({
      tool: "knowledge_recall",
      arguments: { question: scene.followUp },
    });
    expect(next(opened())).toEqual({
      tool: "fetch_many",
      arguments: { documents: [{ documentId: annotations[1].documentId }] },
    });
  }
  expect(next(revision ? opened(...annotations) : opened(annotations[1]))).toEqual({
    tool: "search_many",
    arguments: { queries: [{ query: scene.question, limit: 6 }] },
  });
  const results = { kind: "search.results", results: [] };
  const denied = { kind: "error", code: "original_search_required" };
  expect(() => next(results)).toThrow("Missing completed rehearsal search");
  expect(() => next({ kind: "search.batch", items: [denied] })).toThrow("Missing completed");
  expect(next({ kind: "search.batch", items: [results] })).toEqual({
    tool: "annotate_many",
    arguments: { annotations },
  });
  const items = annotations.map((a) => ({
    kind: "annotate.recorded",
    ref: { documentId: a.documentId },
    ...a,
  }));
  expect(() => next(denied)).toThrow("Unconfirmed scripted citations");
  expect(() => next({ kind: "annotate.batch", items: [items[0], denied] })).toThrow();
  expect(() => next({ kind: "annotate.batch", items: [items[0], items[0]] })).toThrow();
  expect(next({ kind: "annotate.batch", items })).toEqual({ answer: facts[1].value });
  expect(shown.slice(-2)).toEqual([[], []]);
  expect(history).toHaveLength(revision ? 4 : 6);
  expect(budget).toBe(5);
});

const reply = action(JSON.stringify({ answer: "unknown" }), scene.question);
function scoreCase({
  revision = true,
  answer = "76",
  omit = false,
  unread = false,
  old = false,
} = {}) {
  const records = scene.records.concat([scene.correction]);
  const book = new Map(records.map(([, content], i) => [key(i), { id: key(i), content }]));
  const facts = expected(scene, revision && !old).facts;
  const reads = facts
    .slice(0, unread ? 1 : 2)
    .map(({ id }) => ({ id, body: book.get(id).content }));
  const citations = facts
    .slice(0, omit ? 1 : 2)
    .map(({ id }) => ({ id, quote: book.get(id).content }));
  const steps = [
    { tool: "knowledge_recall", args: {}, ms: 2, hits: [], reads, errors: [] },
    {
      tool: "annotate_many",
      args: { citationCount: citations.length },
      citations: citations.length,
      ms: 2,
      hits: [],
      reads: [],
      errors: [],
    },
  ];
  return evaluate(
    scene,
    revision,
    { answer, citations, steps },
    book,
    [reads],
    [
      search(scene.question),
      action(JSON.stringify({ tool: "annotate_many", arguments: {} }), scene.question),
    ],
  );
}

it("requires both accepted quotes, the right revision, and an isolated answer value", () => {
  expect(scoreCase()).toMatchObject({
    grounded: true,
    firstCovered: true,
    quoted: true,
    oneLookup: true,
  });
  expect(scoreCase({ omit: true })).toMatchObject({
    value: true,
    sourceQuoted: false,
    grounded: false,
  });
  expect(scoreCase({ unread: true })).toMatchObject({
    quoted: false,
    sourceQuoted: false,
    pairRead: false,
    grounded: false,
  });
  expect(scoreCase({ old: true })).toMatchObject({
    value: true,
    previousFirst: true,
    previousQuoted: true,
    sourceQuoted: false,
    firstCovered: false,
    quoted: false,
    grounded: false,
  });
  expect(scoreCase({ answer: "176" }).value).toBe(false);
  expect(scoreCase({ answer: "84 credits" })).toMatchObject({ grounded: false, otherOnly: true });
  expect(scoreCase({ answer: "76, previously 84 credits" })).toMatchObject({
    grounded: false,
    mixed: true,
  });
  expect(scoreCase({ revision: false, answer: "84 credits" }).grounded).toBe(true);
  expect(
    evaluate(scene, false, { answer: "unknown", citations: [], steps: [] }, new Map(), [], [reply]),
  ).toMatchObject({
    noTools: true,
    noSearch: true,
    grounded: false,
    first: "answer",
    firstSearch: null,
  });
});

it("separates the initial tool from the first retrieval, including an unanswered citation attempt", () => {
  const annotate = action(JSON.stringify({ tool: "annotate_many", arguments: {} }), scene.question);
  const failure = {
    tool: "annotate_many",
    args: null,
    ms: 2,
    hits: [],
    reads: [],
    errors: ["citation_read_required"],
  };
  const call = { tool: "knowledge_recall", args: {}, ms: 2, hits: [], reads: [], errors: [] };
  const run = (steps, actions) =>
    evaluate(
      scene,
      false,
      { answer: "unknown", citations: [], steps },
      new Map(),
      steps.map(() => []),
      [...actions, reply],
    );
  expect(run([failure], [annotate])).toMatchObject({
    first: "annotate_many",
    firstSearch: null,
    noTools: false,
    noSearch: true,
    lookups: 0,
    grounded: false,
  });
  expect(run([failure, call], [annotate, search(scene.question)])).toMatchObject({
    first: "annotate_many",
    firstSearch: "knowledge_recall",
    noSearch: false,
    exact: true,
    lookups: 1,
    errors: 1,
    grounded: false,
  });
});

it("retains interrupted, failed and unstarted assignments and excludes them from paired gains", () => {
  const cost = { input: 10, cached: 6, output: 1, calls: 2 };
  const metrics = { ...scoreCase(), requests: 2, prior: "none", chatMs: 0 };
  const results = report(roster.slice(0, 8), [
    { ...cost, metrics: { ...metrics, firstCovered: false } },
    { ...cost, metrics: { ...metrics, prior: "second" } },
    undefined,
    { ...cost, failure: "model" },
  ]);
  expect(results).toMatchObject({ started: 4, pending: 4 });
  expect(results.pairs.independent).toMatchObject({
    pairs: 1,
    firstGains: 1,
    sameFirstAction: 1,
    warmRecoveryAndMatchingRequest: 1,
  });
  expect(results.pairs.revision.pairs).toBe(0);
  expect(results.arms["revision-warm"]).toMatchObject({ assigned: 2, interrupted: 1, finished: 0 });
  expect(results.arms["revision-fresh"]).toMatchObject({ failed: 1, tokens: cost });
});
