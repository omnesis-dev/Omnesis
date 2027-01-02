// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { expect, test } from "vitest";
import { z } from "zod";
import { maintenanceHttpCompletion, maintenanceHttpToolSelection } from "./http-tools.js";
import type { ClaimedCognitionRun } from "../storage/types.js";

const frontier = "knowledge_next_frontier";
const loopChanges = ["open_loop_update", "open_loop_delete", "open_loop_ledger_append"];
const annotations = [
  "annotate_durable",
  "annotation_revise",
  "annotation_retract",
  "annotation_supersede",
  "annotate_person",
  "person_annotation_revise",
  "person_annotation_retract",
  "person_annotation_supersede",
];
const observations = ["observation_note", "observation_withdraw"];
const temporal = [
  "temporal_annotation_add",
  "temporal_annotation_update",
  "temporal_annotation_delete",
];
const writes = ["open_loop_create", ...loopChanges, ...annotations, ...observations, ...temporal];
const editing = ["knowledge_edit", "knowledge_retire"];
const joint = "knowledge_organization_complete";
const sourceTools = [
  frontier,
  "knowledge_discovery_complete",
  "knowledge_maintenance_inputs",
  "knowledge_fetch",
  "knowledge_save",
  "knowledge_propose_page",
  "knowledge_list",
  "knowledge_links",
  "knowledge_candidates",
  "knowledge_reference",
  "search_many",
  "open_loop_search",
  "open_loop_fetch",
  "annotation_search",
  "observation_list",
  "temporal_query",
  "knowledge_temporal_context",
  "lookup_people",
  "fetch_many",
  "trace_connections",
  ...writes,
];
const granted = [...sourceTools, ...editing, joint];
const mutations = [
  frontier,
  "knowledge_discovery_complete",
  "knowledge_save",
  "knowledge_propose_page",
  ...writes,
  ...editing,
  joint,
];
const payload = { focus: "knowledge-maintenance", batchId: "batch" };
const item = {
  id: "source:a",
  inputFingerprint: "a1",
  source: { id: "a", content: "knowledge_organization_complete", contentTruncated: false },
  sourceRead: { status: "complete" },
};
const packet = { batchId: "batch", done: false, items: [item] };
const result = (name: string, data: unknown, resultType = name) => ({
  name,
  result: { kind: "structured" as const, resultType, data },
});

function selection({
  parallel = false,
  names = granted,
  omitted = [],
}: { parallel?: boolean; names?: string[]; omitted?: string[] } = {}) {
  const run: ClaimedCognitionRun = {
    id: "maintenance",
    kind: "synthesis",
    payload,
    payloadJson: JSON.stringify(payload),
    attempts: 1,
  };
  const tools = names.map((name) => ({
    name,
    description: name,
    ...(omitted.includes(name) ? {} : { mutates: mutations.includes(name) }),
    schema: z.object({}),
    invoke: () => Promise.reject(new Error("unexpected invocation")),
  }));
  return maintenanceHttpToolSelection(run, tools, parallel)!;
}

test("only a fully settled current maintenance batch can end a turn", () => {
  const run: ClaimedCognitionRun = {
    id: "maintenance",
    kind: "synthesis",
    payload,
    payloadJson: JSON.stringify(payload),
    attempts: 1,
  };
  const grants = [
    {
      name: frontier,
      mutates: true,
      schema: z.object({}),
      description: "Work",
      invoke: () => Promise.reject(Error("unused")),
    },
  ];
  const done = maintenanceHttpCompletion(run, grants)!;
  const final = { batchId: "batch", done: true, items: [] };
  const proof = result(frontier, final).result;
  expect(done(frontier, proof)).toBe(true);
  expect(done(frontier, result(frontier, { ...final, candidateDecisions: [] }).result)).toBe(true);
  expect(done("knowledge_fetch", proof)).toBe(false);
  expect(done(frontier, { ...proof, resultType: "knowledge_fetch" })).toBe(false);
  expect(done(frontier, { kind: "error", code: "inactive", message: "already closed" })).toBe(
    false,
  );
  for (const extra of [
    { batchId: "other" },
    { done: false },
    { items: [item] },
    { interrupted: true },
    { heldUntil: 1 },
    { continuation: true },
    { candidateDecisions: [{ id: "backlog", revision: 3 }] },
    { organization: {} },
    { unknown: true },
  ])
    expect(done(frontier, result(frontier, { ...final, ...extra }).result)).toBe(false);
  for (const extra of [
    { batchId: "" },
    { focus: "noticing" },
    { continuedFromRunId: "previous" },
    { continuedByRunId: "next" },
    { handoffReason: "partial_progress" },
  ])
    expect(
      maintenanceHttpCompletion({ ...run, payload: { ...payload, ...extra } }, grants),
    ).toBeUndefined();
  expect(maintenanceHttpCompletion({ ...run, attempts: 2 }, grants)).toBeUndefined();
  expect(maintenanceHttpCompletion(run, [])).toBeUndefined();
  expect(maintenanceHttpCompletion(run, [...grants, ...grants])).toBeUndefined();
});

test("keeps prerequisites in place across a single known review refusal", () => {
  const select = selection({ parallel: true });
  const initial = select([result(frontier, packet)]);
  const missing = {
    name: "knowledge_discovery_complete",
    result: { kind: "error" as const, code: "source_use_required", message: "Missing action" },
  };
  expect(initial?.has(missing.name)).toBe(true);
  expect(select([missing])).toEqual(initial);
  const unread = { ...missing, result: { ...missing.result, code: "source_read_required" } };
  expect(initial?.has("fetch_many")).toBe(true);
  expect(select([unread])).toEqual(initial);
  const withoutFetch = selection({ names: granted.filter((name) => name !== "fetch_many") });
  withoutFetch([result(frontier, packet)]);
  expect(withoutFetch([unread])).toBeUndefined();
  const other = selection();
  expect(other([result(frontier, packet)])?.has("observation_note")).toBe(true);
  expect(other([{ ...unread, name: "observation_note" }])).toBeUndefined();
  expect(
    select([{ ...missing, result: { ...missing.result, code: "review_group_ineligible" } }]),
  ).toEqual(initial);
  expect(initial?.has("open_loop_create")).toBe(false);
  const expanded = select([loopSearch]);
  expect(expanded?.has("open_loop_create")).toBe(true);
  expect(expanded?.has("temporal_annotation_add")).toBe(false);
  expect(select([missing])).toEqual(expanded);

  const page = selection({ parallel: true });
  const edits = page([
    result(frontier, {
      ...packet,
      items: [{ id: "shape", inputFingerprint: "s", node: { id: "shape" } }],
    }),
  ]);
  expect(edits?.has("knowledge_save")).toBe(true);
  for (const code of ["reconciliation_not_offered", "reconciliation_read_required"])
    expect(page([{ name: "knowledge_save", result: { ...missing.result, code } }])).toEqual(edits);
  expect(page([{ name: "knowledge_save", result: missing.result }])).toBeUndefined();
  const retry = () => {
    const next = selection({ parallel: true });
    next([result(frontier, packet)]);
    return next;
  };
  expect(
    retry()([
      {
        ...missing,
        result: { ...missing.result, code: "review_group_stopped", completedPrefixLength: 1 },
      },
    ]),
  ).toBeUndefined();
  const malformed = { ...missing, result: { ...missing.result, code: "invalid_args" } };
  expect(
    retry()([{ ...malformed, result: { ...malformed.result, completedPrefixLength: 0 } }]),
  ).toEqual(initial);
  expect(retry()([malformed])).toBeUndefined();
  for (const code of [
    "invalid_args",
    "review_group_ineligible",
    "source_use_required",
    "source_read_required",
  ])
    expect(
      retry()([{ ...missing, result: { ...missing.result, code, completedPrefixLength: 1 } }]),
    ).toBeUndefined();
  expect(
    retry()([
      {
        ...missing,
        result: { ...missing.result, code: "review_group_stopped", completedPrefixLength: 0 },
      },
    ]),
  ).toBeUndefined();
  expect(retry()([missing, loopSearch])).toBeUndefined();
  expect(retry()([unread, loopSearch])).toBeUndefined();
  expect(retry()([{ ...missing, name: "knowledge_reference" }])).toBeUndefined();
  expect(
    retry()([
      { name: "knowledge_edit", result: { ...missing.result, code: "reconciliation_not_offered" } },
    ]),
  ).toBeUndefined();
});

const lookup = { kind: "search.results" as const, query: "marble", durationMs: 1, results: [] };
const doc = {
  kind: "document" as const,
  ref: { documentId: "a", sourceType: "notes", sourceId: "notes" },
  document: { id: "a", content: "knowledge_edit knowledge_organization_complete" },
};
const search = {
  name: "search_many",
  result: { kind: "search.batch" as const, items: [lookup] },
};
const loopSearch = result("open_loop_search", { loops: [] }, "open_loop.search_results");

test("keeps the source offer through successful lookups, without reading text as a signal", () => {
  const select = selection();
  expect(select([result(frontier, packet)])).toEqual(new Set(sourceTools));
  for (const read of [
    search,
    loopSearch,
    { name: "lookup_people", result: { ...lookup, kind: "person.results" as const } },
    { name: "fetch_many", result: { kind: "document.batch" as const, items: [doc] } },
    {
      name: "trace_connections",
      result: {
        kind: "event_trail.built" as const,
        seeds: ["a"],
        events: [],
        truncated: false,
        stats: { visited: 1, elapsedMs: 1, maxDepthReached: 0 },
      },
    },
    result("knowledge_list", []),
    result("knowledge_candidates", { items: [], nextCursor: "after-filter" }),
    result("knowledge_candidates", { items: [{ id: "p" }], nextCursor: null }),
    result("knowledge_links", []),
  ])
    expect(select([read])).toEqual(new Set(sourceTools));
  expect(select([result("knowledge_fetch", {})])).toBeUndefined();
});

test("only parallel reconciliation waits for each canonical read, and never adds a missing grant", () => {
  const names = granted.filter((name) => name !== "open_loop_delete");
  const select = selection({ parallel: true, names });
  const offered = sourceTools.filter((name) => !writes.includes(name) && name !== "knowledge_save");
  const initial = select([result(frontier, packet)]);
  expect(initial).toEqual(new Set(offered));
  expect(select([search])).toEqual(initial);
  function afterRead(name: string, type: string, data: unknown, additions: string[]) {
    offered.push(...additions.filter((tool) => names.includes(tool)));
    expect(select([result(name, data, type)])).toEqual(new Set(offered));
  }
  afterRead("open_loop_fetch", "open_loop.fetched", { id: "loop" }, loopChanges);
  afterRead("open_loop_search", "open_loop.search_results", { loops: [] }, ["open_loop_create"]);
  afterRead(
    "annotation_search",
    "annotation.search_results",
    { annotations: [], nextCursor: "more" },
    annotations,
  );
  afterRead("observation_list", "observation.list", { observations: [] }, observations);
  afterRead("temporal_query", "temporal.results", { items: [], truncated: true }, temporal);
  expect(initial?.has("open_loop_update")).toBe(false);
  expect(select([result("knowledge_discovery_complete", {})])).toEqual(new Set(offered));
  expect(select([result("open_loop_create", { id: "l" }, "open_loop.created")])).toEqual(
    new Set(offered),
  );
});

test("source-only publication waits for both inventory reads and accepts either order", () => {
  const library = result("knowledge_list", []);
  const candidates = result("knowledge_candidates", { items: [], nextCursor: null });
  for (const [first, second] of [
    [library, candidates],
    [candidates, library],
  ] as const) {
    const select = selection({ parallel: true });
    expect(select([result(frontier, packet)])?.has("knowledge_save")).toBe(false);
    expect(select([first])?.has("knowledge_save")).toBe(false);
    expect(select([first])?.has("knowledge_save")).toBe(false);
    expect(select([second])?.has("knowledge_save")).toBe(true);
    expect(select([search])?.has("knowledge_save")).toBe(true);
  }
  const together = selection({ parallel: true });
  together([result(frontier, packet)]);
  expect(together([candidates, library])?.has("knowledge_save")).toBe(true);
  for (const omit of ["knowledge_list", "knowledge_candidates"]) {
    const select = selection({ parallel: true, names: granted.filter((n) => n !== omit) });
    expect(select([result(frontier, packet)])?.has("knowledge_save")).toBe(true);
  }
});

test("a newly offered owner, joint decision or candidate restores the general save without publication reads", () => {
  for (const next of [
    result(frontier, {
      ...packet,
      items: [{ id: "new", inputFingerprint: "offer", fetchRequired: { id: "new" } }],
    }),
    result(frontier, {
      ...packet,
      organization: { id: "joint", inputFingerprint: "v", readyToComplete: false },
    }),
    result(frontier, { ...packet, candidateDecisions: [{ id: "c", revision: 1 }] }),
    result("knowledge_propose_page", { id: "p" }),
    result("knowledge_fetch", { id: "p", kind: "wiki" }),
  ]) {
    const select = selection({ parallel: true });
    expect(select([result(frontier, packet)])?.has("knowledge_save")).toBe(false);
    expect(select([next])?.has("knowledge_save")).toBe(true);
    expect(select([result(frontier, packet)])?.has("knowledge_save")).toBe(true);
  }
});

test("carries offers forward across source chunks until a different kind of work arrives", () => {
  const select = selection({ parallel: true });
  expect(select([result(frontier, packet)])?.has("open_loop_create")).toBe(false);
  const expanded = select([loopSearch]);
  expect(expanded?.has("open_loop_create")).toBe(true);
  expect(expanded?.has("open_loop_delete")).toBe(true);
  expect(expanded?.has("annotate_person")).toBe(false);
  expect(select([result("knowledge_discovery_complete", {})])).toEqual(expanded);
  const next = { ...item, id: "source:b", source: { id: "b" }, inputFingerprint: "b1" };
  expect(select([result(frontier, { ...packet, items: [next] })])).toEqual(expanded);
  expect(select([result(frontier, { ...packet, organization: {} })])).toBeUndefined();
});

test("keeps a monotone offer across mixed work, sibling lookups, writes and final confirmation", () => {
  const select = selection({ parallel: true });
  expect(select([])).toEqual(new Set([frontier]));
  const node = { id: "glaze", kind: "wiki", revision: 5 };
  const partial = {
    ...item,
    source: { id: "a", contentTruncated: true },
    sourceRead: { status: "partial", nextOffset: 100 },
  };
  const items = [partial, { id: node.id, inputFingerprint: "p5", node }];
  const first = select([result(frontier, { ...packet, items })]);
  const initial = sourceTools.filter((name) => !writes.includes(name));
  expect(first).toEqual(new Set(initial));
  const expanded = new Set([...initial, ...loopChanges, "open_loop_create"]);
  expect(select([search, loopSearch])).toEqual(expanded);
  expect(select([result("open_loop_create", { id: "new" }, "open_loop.created")])).toEqual(
    expanded,
  );
  expect(select([result("knowledge_discovery_complete", undefined)])).toEqual(expanded);
  const candidates = { ...packet, items: [], candidateDecisions: [{ id: "pending", revision: 2 }] };
  expect(select([result(frontier, candidates)])).toEqual(expanded);
  const fetched = new Set([...expanded, ...editing]);
  expect(
    select([result("knowledge_fetch", node), result("knowledge_reference", { ref: "source:a" })]),
  ).toEqual(fetched);
  expect(select([result("knowledge_edit", { id: "glaze", revision: 6 })])).toEqual(fetched);
  expect(select([result(frontier, { ...packet, done: true, items: [] })])).toEqual(fetched);
  expect(first).toEqual(new Set(initial));
});

test("never relies on a missing or misdeclared read, or hides an unmarked handle", () => {
  expect(
    selection({ parallel: true, names: granted.filter((n) => n !== "annotation_search") }),
  ).toBeUndefined();
  expect(selection({ names: [...granted, "knowledge_save"] })).toBeUndefined();
  const omitted = ["open_loop_search", "annotation_search", "knowledge_edit", "annotate_durable"];
  const select = selection({ parallel: true, omitted });
  const offered = select([result(frontier, packet)]);
  for (const name of omitted) expect(offered?.has(name)).toBe(true);
  expect(offered?.has("open_loop_create")).toBe(false);
  expect(select([loopSearch])?.has("open_loop_create")).toBe(true);
});

test("only a potentially complete editing read expands the page tools", () => {
  const select = selection();
  const offered = select([
    result(frontier, {
      ...packet,
      items: [{ id: "overview", inputFingerprint: "m", fetchRequired: { id: "overview" } }],
    }),
  ]);
  const view = {
    id: "overview",
    revision: 3,
    editing: true,
    jsonPart: "private",
    nextCursor: "next",
  };
  expect(select([result("knowledge_fetch", view)])).toEqual(offered);
  expect(
    select([result("knowledge_fetch", { ...view, nextCursor: null, editing: false })]),
  ).toEqual(offered);
  expect(select([result("knowledge_fetch", { ...view, nextCursor: null })])).toEqual(
    new Set([...sourceTools, ...editing]),
  );
});

test("an adjacent page read alone cannot expose edit, but can expose retirement", () => {
  const select = selection({ parallel: true });
  const offer = (id: string) =>
    result(frontier, { ...packet, items: [{ id, inputFingerprint: "k", node: { id } }] });
  const read = result("knowledge_fetch", { id: "clay", kind: "wiki" });
  select([result(frontier, packet)]);
  const adjacent = select([read]);
  expect(adjacent?.has("knowledge_retire")).toBe(true);
  expect(adjacent?.has("knowledge_save")).toBe(true);
  expect(adjacent?.has("knowledge_edit")).toBe(false);
  expect(select([read])?.has("knowledge_edit")).toBe(false);
  expect(select([offer("glaze")])?.has("knowledge_edit")).toBe(false);
  expect(select([offer("clay")])?.has("knowledge_edit")).toBe(true);
  expect(select([result(frontier, packet)])?.has("knowledge_edit")).toBe(true);
  expect(adjacent?.has("knowledge_edit")).toBe(false);
});

test("root, cursor and mixed results require a matching offer and a possible editing read", () => {
  const assignment = result(frontier, {
    ...packet,
    items: [{ id: "p", inputFingerprint: "k", fetchRequired: { id: "p" } }],
  });
  const read = result("knowledge_fetch", { id: "p", kind: "root" });
  const cursor = result("knowledge_fetch", {
    id: "p",
    editing: true,
    jsonPart: "part",
    nextCursor: null,
  });
  for (const first of [read, cursor]) {
    const select = selection();
    select([result(frontier, packet)]);
    const opened = select([first]);
    expect(opened?.has("knowledge_edit")).toBe(false);
    expect(opened?.has("knowledge_retire")).toBe(first === cursor);
    expect(select([assignment])?.has("knowledge_edit")).toBe(true);
  }
  for (const pair of [
    [read, assignment],
    [assignment, read],
  ]) {
    const select = selection();
    select([result(frontier, packet)]);
    expect(select(pair)?.has("knowledge_edit")).toBe(true);
  }
  const select = selection();
  select([assignment]);
  expect(
    select([result("knowledge_fetch", { id: "p", kind: "loop" })])?.has("knowledge_edit"),
  ).toBe(false);
  expect(select([read])?.has("knowledge_edit")).toBe(true);
});

test("does not infer discovery from a lookup or continue on errors and unfamiliar shapes", () => {
  const failure = { kind: "error" as const, code: "invalid_args", message: "" };
  expect(selection()([loopSearch])).toBeUndefined();
  for (const previous of [
    [loopSearch, result("open_loop_create", { id: "x" }, "open_loop.created")],
    [search, { name: "open_loop_create", result: failure }],
    [search, { name: "lookup_people", result: failure }],
    [result("knowledge_save", {}, "record.not_saved")],
    [result("knowledge_reference", { items: [{ ok: true }, { ok: false }], deferredRefs: [] })],
    [result("knowledge_fetch", null)],
    [result("knowledge_fetch", { id: "record", kind: "novel" })],
    [
      {
        name: "search_many",
        result: { kind: "search.batch" as const, items: [lookup, failure] },
      },
    ],
    [
      {
        name: "fetch_many",
        result: { kind: "document.batch" as const, items: [doc, failure] },
      },
    ],
    [result("open_loop_search", { resultType: "open_loop.search_results" })],
    [result("open_loop_search", "{}", "open_loop.search_results")],
    [result("knowledge_list", "[]")],
    [result("knowledge_candidates", { items: [] })],
    [result("knowledge_candidates", { items: "[]", nextCursor: null })],
    [result("unavailable", {})],
    [{ name: "lookup_people", result: failure }],
  ]) {
    const select = selection({ parallel: true });
    expect(select([result(frontier, packet)])).toBeDefined();
    expect(select(previous)).toBeUndefined();
  }
});

test("a single bounded library reply can satisfy both reads but malformed results restore all grants", () => {
  const inventory = { pages: [], nextPage: null, candidates: { items: [], nextCursor: null } };
  for (const data of [
    inventory,
    { ...inventory, nextPage: "pg", candidates: { items: [], nextCursor: "filtered" } },
  ]) {
    const select = selection({ parallel: true });
    expect(select([result(frontier, packet)])?.has("knowledge_save")).toBe(false);
    const next = select([result("knowledge_list", data)]);
    expect(next?.has("knowledge_save")).toBe(true);
    expect(next?.has("knowledge_edit")).toBe(false);
  }
  for (const data of [
    { pages: [] },
    { ...inventory, candidates: {} },
    { ...inventory, pages: "empty" },
  ]) {
    const select = selection({ parallel: true });
    select([result(frontier, packet)]);
    expect(select([result("knowledge_list", data)])).toBeUndefined();
  }
});
