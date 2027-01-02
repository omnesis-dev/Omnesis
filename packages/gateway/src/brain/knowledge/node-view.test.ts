// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Database from "better-sqlite3";
import { afterEach, beforeEach, expect, it } from "vitest";
import { createLogger } from "@omnesis/core";
import { serializeToolResultForModel } from "@omnesis/agent";
import { resolveBrainSettings } from "../config.js";
import { createBriefsStorageTables } from "../storage/schema.js";
import { createKnowledgeTables, getKnowledgeClaims, saveKnowledgeNode } from "./storage.js";
import { createKnowledgeWorkTables } from "./work-schema.js";
import { KnowledgeService } from "./service.js";
import { directKnowledgeGate } from "./writer.js";
import { buildKnowledgeTools } from "./tools.js";
import { fitKnowledgeFrontierItem } from "./engine-frontier.js";
import { KnowledgeReadPages } from "./node-read-pages.js";
import type { ToolHandle } from "@omnesis/agent";
import type { KnowledgeNodeView } from "./node-view.js";

let db: Database.Database;
let tools: ToolHandle[];
const invocation = { sessionId: "view-session", messageId: "view-message" };
const markup =
  '<claim id="hours" refs="source:notice">The studio opens at nine on weekdays.</claim>';

beforeEach(() => {
  db = new Database(":memory:");
  db.exec(
    "CREATE TABLE documents(id TEXT PRIMARY KEY,content TEXT,content_hash TEXT); INSERT INTO documents VALUES('notice','The studio opens at nine on weekdays.','v1')",
  );
  createBriefsStorageTables(db);
  createKnowledgeTables(db);
  createKnowledgeWorkTables(db);
  const service = new KnowledgeService({
    tasksEnabled: () => true,
    db,
    writeGate: directKnowledgeGate(db),
    getSettings: () => resolveBrainSettings(),
    clock: () => 10,
    log: createLogger("test:node-view"),
  });
  saveKnowledgeNode(
    db,
    {
      id: "studio",
      kind: "wiki",
      title: "Studio hours",
      markdown: markup,
      expectedRevision: 0,
      inputVersions: { "source:notice": "v1" },
      metadata: { importance: 0.4, lastReviewedAt: 5, reviewDecision: "defer" } as never,
    },
    1,
  );
  tools = buildKnowledgeTools(service, { runId: "run" });
});
afterEach(() => db.close());

const handle = (name: string) => tools.find((tool) => tool.name === name)!;
const fetchView = async () => {
  const result = (await handle("knowledge_fetch").invoke(
    { id: "studio", editing: true },
    invocation,
  )) as { kind: "structured"; data: KnowledgeNodeView };
  return result.data;
};
const saveIssues = (node: Record<string, unknown>, extra: Record<string, unknown> = {}) => {
  const parsed = handle("knowledge_save").schema.safeParse({ node, ...extra });
  return parsed.success ? [] : parsed.error.issues.map((issue) => issue.message);
};

it("counts the tool envelope when deciding whether one editing reply fits", async () => {
  const view = await fetchView();
  const text = "Wheel throwing. ".repeat(300);
  view.markdown = '<claim id="hours" refs="source:notice">' + text + "</claim>";
  view.readOnly.claims[0]!.text = text;
  const pages = new KnowledgeReadPages();
  const size = (data: object) =>
    serializeToolResultForModel({ kind: "structured", resultType: "knowledge_fetch", data }).length;
  const read = () =>
    pages.read(
      view,
      true,
      undefined,
      { maxCharacters: 12_000, stage: (_, commit) => commit() },
      () => "same",
      () => {},
    );
  view.markdown += "x".repeat(12_000 - size(view));
  expect(size(view)).toBe(12_000);
  expect(read()).toBe(view);
  view.markdown += "x";
  expect(size(view)).toBe(12_001);
  expect(JSON.stringify(view).length).toBeLessThan(12_000);
  const reply = read();
  expect(reply).toHaveProperty("markdown", view.markdown);
  expect(reply).not.toHaveProperty("readOnly.claims.0.text");
  expect(size(reply)).toBeLessThan(12_000);
});

it("keeps every claim copy when the tagged view cannot reproduce all of them", async () => {
  const pages = new KnowledgeReadPages();
  const view = await fetchView();
  const text = "An open studio. ".repeat(450);
  view.markdown = '<claim id="hours" refs="source:notice">' + text + "</claim>";
  const claim = view.readOnly.claims[0]!;
  claim.text = text;
  const read = (node: KnowledgeNodeView, editing = true) =>
    pages.read(
      node,
      editing,
      undefined,
      undefined,
      () => "same",
      () => {},
    );
  expect(read(view)).not.toHaveProperty("readOnly.claims.0.text");
  expect(read(view, false)).toBe(view);
  for (const node of [
    { ...view, kind: "observation" as const },
    { ...view, markdown: view.markdown.replace("</claim>", "") },
    { ...view, markdown: view.markdown.replace("hours", "schedule") },
    { ...view, markdown: view.markdown.replace("studio", "hall") },
    { ...view, markdown: view.markdown + '<claim id="late" refs="">Extra.</claim>' },
  ])
    expect(read(node)).toBe(node);
  claim.parentId = "schedule";
  expect(read(view)).toBe(view);
});

it("rejects a changed audience or verification during a compact read, even with more room", async () => {
  const view = await fetchView();
  const claim = view.readOnly.claims[0]!;
  claim.text = "Printing class. ".repeat(950);
  view.markdown = '<claim id="hours" refs="source:notice">' + claim.text + "</claim>";
  const pages = new KnowledgeReadPages();
  let scope = "first";
  let credited = 0;
  const read = (cursor?: string) =>
    pages.read(
      view,
      true,
      cursor,
      {
        maxCharacters: cursor ? Infinity : 12_000,
        stage: (_, commit) => commit(),
      },
      () => scope,
      () => credited++,
    );
  const first = read();
  if (!("jsonPart" in first) || !first.nextCursor) throw Error("Expected a continuation");
  const next = () => read(first.nextCursor!);
  scope = "second";
  expect(next).toThrow(/Page or cursor changed/);
  scope = "first";
  const original = claim.verification;
  claim.verification = "rejected";
  expect(next).toThrow(/Page or cursor changed/);
  expect(credited).toBe(0);
  claim.verification = original;
  const last = next();
  if (!("jsonPart" in last)) throw Error("Expected the last part");
  expect(last.nextCursor).toBeNull();
  const reply = JSON.parse(first.jsonPart + last.jsonPart);
  expect(reply.markdown).toBe(view.markdown);
  expect(reply.readOnly.claims[0]).not.toHaveProperty("text");
  expect(credited).toBe(1);
});

it("keeps one complete page body for reading, editing and exact-fit frontier offers", async () => {
  const reading = await handle("knowledge_fetch").invoke({ id: "studio" }, invocation);
  const plain = "The studio opens at nine on weekdays.";
  expect(reading).toMatchObject({ kind: "structured", data: { markdown: plain } });
  expect(reading).not.toHaveProperty("data.plainText");
  const node = await fetchView();
  expect(node).not.toHaveProperty("plainText");
  expect(node.markdown).toBe(markup);
  expect(node.readOnly.claims[0]).toMatchObject({ text: plain, refs: ["source:notice"] });
  const item = {
    id: node.id,
    node,
    depth: 0,
    inputFingerprint: "v",
    inputVersions: { [node.id]: node.revision },
    pendingClaimIds: ["hours"],
  };
  const budget = JSON.stringify(item).length;
  expect(fitKnowledgeFrontierItem(item, budget, true)?.node).toBe(node);
  expect(fitKnowledgeFrontierItem(item, budget - 1, true)?.fetchRequired?.id).toBe(node.id);
  const prior = { ...item, node: { ...node, plainText: plain } };
  expect(fitKnowledgeFrontierItem(prior, budget, true)?.fetchRequired?.id).toBe(node.id);
});

it("returns a node whose editable fields knowledge_save accepts unchanged", async () => {
  const view = await fetchView();
  expect(view.claims).toEqual([
    {
      id: "hours",
      supportLogic: "all",
      attribution: null,
      modality: "observation",
      epistemicStatus: "asserted",
      validFrom: null,
      validUntil: null,
    },
  ]);
  expect(view.metadata).toEqual({ importance: 0.4 });
  expect(view.readOnly.review).toMatchObject({ lastReviewedAt: 5, reviewDecision: "defer" });
  expect(view.readOnly.claims[0]).toMatchObject({ id: "hours", refs: ["source:notice"] });

  const node = {
    id: view.id,
    kind: view.kind,
    title: view.title,
    markdown: view.markdown,
    expectedRevision: view.revision,
    claims: view.claims,
    metadata: view.metadata,
  };
  expect(saveIssues(node)).toEqual([]);
  expect(await handle("knowledge_save").invoke({ node }, invocation)).toMatchObject({
    kind: "structured",
    data: { node: { revision: 2 } },
  });
});

it("names where a read-only value belongs when a save echoes it back", async () => {
  const view = await fetchView();
  const base = {
    id: view.id,
    kind: view.kind,
    title: view.title,
    markdown: view.markdown,
    expectedRevision: view.revision,
  };

  const [refs] = saveIssues({
    ...base,
    claims: [{ ...view.claims[0], refs: view.readOnly.claims[0]!.refs }],
  });
  expect(refs).toContain('"refs" is read-only claim state');
  expect(refs).toContain("claims[].relations");

  const [reviewed] = saveIssues({ ...base, reviewedClaimIds: ["hours"] });
  expect(reviewed).toContain('"reviewedClaimIds" belongs at the top level beside node');

  const [review] = saveIssues({ ...base, metadata: { ...view.metadata, ...view.readOnly.review } });
  expect(review).toContain('"lastReviewedAt" is system-owned review state');
  expect(review).toContain(
    "importance, volatility, uncertainty, activity, nextReviewAt, checkpointAt",
  );

  const [unknown] = saveIssues({ ...base, colour: "blue" });
  expect(unknown).toBe('Unrecognized key: "colour" is not accepted here');
});

it("never lets an echoed verification attest a claim", async () => {
  const view = await fetchView();
  const before = getKnowledgeClaims(db, "studio")[0]!.verification;
  const issues = saveIssues({
    id: view.id,
    kind: view.kind,
    title: view.title,
    markdown: view.markdown,
    expectedRevision: view.revision,
    claims: [{ ...view.claims[0], verification: "verified" }],
  });
  expect(issues[0]).toContain('"verification" is read-only claim state');
  expect(getKnowledgeClaims(db, "studio")[0]!.verification).toBe(before);
});
