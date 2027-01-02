// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { expect, it, onTestFinished } from "vitest";
import { createLogger } from "@omnesis/core";
import {
  convertToolsToResponses,
  convertToolsToCodexDynamicTools,
  zodToJsonSchema,
} from "@omnesis/agent";
import { createFreshTestMemoryDatabase } from "../../testing/fresh-database.js";
import { resolveBrainSettings } from "../config.js";
import { KnowledgeService } from "./service.js";
import { KnowledgeEngine } from "./engine.js";
import { directKnowledgeGate } from "./writer.js";
import { buildKnowledgeTools } from "./tools.js";

function fixture(tasksEnabled = true) {
  const db = createFreshTestMemoryDatabase();
  onTestFinished(() => {
    db.close();
  });
  db.exec(`INSERT INTO knowledge_batches(id,run_id,creation_fingerprint,tier,status,created_at,updated_at)
    VALUES('schema-batch','schema-run','initial','routine','running',1,1)`);
  const log = createLogger("knowledge-schema-test"),
    getSettings = () => resolveBrainSettings(),
    clock = () => 1;
  const writeGate = directKnowledgeGate(db);
  const service = new KnowledgeService({
    tasksEnabled: () => tasksEnabled,
    db,
    writeGate,
    getSettings,
    clock,
    log,
  });
  const engine = new KnowledgeEngine({
    db,
    service,
    writeGate,
    getSettings,
    clock,
    log,
    decisions: { getDecision: () => null, log, recordSpend: async () => {} },
  });
  const tools = buildKnowledgeTools(service, {
    runId: "schema-run",
    batchId: "schema-batch",
    engine,
  });
  return { service, tools };
}

it("advertises actual placement fields and dynamic revision maps to model backends", () => {
  const { tools } = fixture();
  const save = tools.find((tool) => tool.name === "knowledge_save")!;
  const schema = zodToJsonSchema(save.schema);
  const branches = schema.properties?.placementAssessment?.anyOf;
  expect(branches).toHaveLength(3);
  const integrated = branches!.find((branch) =>
    branch.properties?.status?.enum?.includes("integrated"),
  )!;
  expect(integrated.required).toEqual(["status", "reason", "links"]);
  expect(integrated.additionalProperties).toBe(false);
  const links = integrated.properties!.links!;
  expect(links).toMatchObject({ type: "array", minItems: 1, maxItems: 16 });
  expect(links.items).toMatchObject({
    type: "object",
    required: ["fromId", "toId", "kind", "otherRevision"],
    additionalProperties: false,
    properties: {
      fromId: { type: "string" },
      toId: { type: "string" },
      kind: { type: "string", enum: ["part_of", "belongs_to_project", "related_to"] },
      otherRevision: { type: "integer", minimum: 0 },
    },
  });
  expect(schema.additionalProperties).toBe(false);
  expect(schema.properties?.node?.properties?.inputVersions).toMatchObject({
    type: "object",
    additionalProperties: { anyOf: [{ type: "string" }, { type: "integer", minimum: 0 }] },
  });
  expect(schema.properties?.node?.properties?.ownerId?.anyOf).toEqual([
    { type: "string", minLength: 1, maxLength: 256 },
    { type: "null" },
  ]);
  const organization = tools.find((tool) => tool.name === "knowledge_organization_complete")!;
  expect(zodToJsonSchema(organization.schema).properties?.targetVersions).toEqual({
    type: "object",
    additionalProperties: { type: "integer", minimum: 0 },
  });
  // Production adapters must transport these nested shapes without flattening them.
  expect(convertToolsToResponses([save])[0]!.parameters).toEqual(schema);
  expect(convertToolsToCodexDynamicTools([save])[0]!.inputSchema).toEqual(schema);
});

it.each(["knowledge_save", "knowledge_edit"])(
  "keeps %s nested on the wire and recognizes only unambiguous maintenance calls",
  async (name) => {
    const { tools, service } = fixture(false);
    const handle = tools.find((tool) => tool.name === name)!;
    const ordinary = buildKnowledgeTools(service, { runId: "plain" }).find(
      (tool) => tool.name === name,
    )!;
    const schema = zodToJsonSchema(handle.schema);
    expect(schema.required).toEqual(["node"]);
    expect(schema.additionalProperties).toBe(false);
    expect(schema.properties).not.toHaveProperty("expectedRevision");
    expect(schema.properties).not.toHaveProperty("inputVersions");
    expect(convertToolsToResponses([handle])[0]!.parameters).toEqual(schema);
    expect(convertToolsToCodexDynamicTools([handle])[0]!.inputSchema).toEqual(schema);
    const page =
      name === "knowledge_save"
        ? { id: "kiln", kind: "wiki", title: "Firing guide", markdown: "Instructions" }
        : { id: "kiln", edits: [{ op: "replace_text", old: "red", new: "blue" }] };
    const node = { ...page, expectedRevision: 4, inputVersions: { "source:manual": "v4" } };
    const review = { reviewedClaimIds: ["clay"], inputFingerprint: "read-four" };
    const canonical = { node, ...review };
    const flat = Object.freeze({ ...node, ...review });
    const { expectedRevision, ...rest } = node;
    const { inputVersions } = node;
    const split = Object.freeze({
      node: Object.freeze({ ...page, expectedRevision }),
      inputVersions,
      ...review,
    });
    for (const input of [
      flat,
      { node: rest, expectedRevision, ...review },
      split,
      { node: page, expectedRevision, inputVersions, ...review },
      canonical,
    ]) {
      const parsed = handle.schema.parse(input);
      expect(parsed).toEqual(canonical);
      expect(handle.schema.parse(parsed)).toEqual(canonical);
      expect(handle.summarize?.(input)).toEqual(handle.summarize?.(canonical));
    }
    expect(ordinary.schema.safeParse(flat).success).toBe(false);
    expect(ordinary.schema.safeParse(split).success).toBe(false);
    expect(split.node).not.toHaveProperty("inputVersions");
    expect(handle.schema.safeParse({ ...flat, kind: "loop" }).success).toBe(false);
    expect(
      handle.schema.safeParse({
        ...flat,
        curationDeferral: {
          reasonCode: "insufficient_useful_context",
          reason: "Still reviewing",
          factualRepair: { claimIds: ["clay"] },
        },
      }).success,
    ).toBe(false);
    for (const invalid of [
      { ...canonical, expectedRevision: 4 },
      { ...canonical, expectedRevision: 5 },
      { ...canonical, inputVersions },
      { ...canonical, inputVersions: { "source:manual": "v5" } },
      { ...canonical, inputVersions: {}, expectedRevision },
      { ...split, inputVersions: { "source:manual": null } },
      { ...split, inputVersions: "v4" },
      { ...split, readOnly: {} },
      { ...split, id: "other" },
      { ...split, node: { ...page, inputVersions }, expectedRevision },
      { ...canonical, id: node.id },
      { ...canonical, node: { ...node, ...review } },
      { ...flat, node: null },
      { ...flat, node: {} },
      { ...flat, readOnly: {} },
      { ...flat, revision: 4 },
      { ...flat, expectedRevision: "4" },
      { ...flat, expectedRevision: -1 },
      { ...flat, inputVersions: { "source:manual": null } },
      { ...review, id: node.id },
    ]) {
      expect(handle.schema.safeParse(invalid).success).toBe(false);
      expect(
        await handle.invoke(invalid, { sessionId: "schema", messageId: "invalid" }),
      ).toMatchObject({
        kind: "error",
        code: "invalid_arguments",
      });
    }
    if (name === "knowledge_save") expect(handle.schema.safeParse(page).success).toBe(false);
    else expect(handle.schema.parse(page)).toEqual({ node: page });
  },
);
