// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { expect, test } from "vitest";
import { z } from "zod";
import { maintenanceHttpToolSelection } from "./http-tools.js";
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
const granted = [
  ...sourceTools,
  "knowledge_edit",
  "knowledge_retire",
  "knowledge_organization_complete",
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
}: { parallel?: boolean; names?: string[] } = {}) {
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
    mutates: writes.includes(name),
    schema: z.object({}),
    invoke: () => Promise.reject(new Error("unexpected invocation")),
  }));
  return maintenanceHttpToolSelection(run, tools, parallel)!;
}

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
  const offered = sourceTools.filter((name) => !writes.includes(name));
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
  expect(select([result("open_loop_create", {})])).toBeUndefined();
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

test("does not infer discovery from a lookup or continue on errors and unfamiliar shapes", () => {
  const failure = { kind: "error" as const, code: "invalid_args", message: "" };
  expect(selection()([loopSearch])).toBeUndefined();
  for (const previous of [
    [search, loopSearch],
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
