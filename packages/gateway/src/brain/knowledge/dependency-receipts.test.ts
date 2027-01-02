// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Database from "better-sqlite3";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { z } from "zod";
import { createLogger } from "@omnesis/core";
import { serializeToolResultForModel, type ToolHandle } from "@omnesis/agent";
import { resolveBrainSettings } from "../config.js";
import { createOpenLoop } from "../storage/open-loops.js";
import { createBriefsStorageTables } from "../storage/schema.js";
import { convertKnowledgeOwner } from "./owner-adapters.js";
import { createKnowledgeTables, getKnowledgeNode, saveKnowledgeNode } from "./storage.js";
import { createKnowledgeWorkTables } from "./work-schema.js";
import { KnowledgeService } from "./service.js";
import { directKnowledgeGate } from "./writer.js";
import { buildKnowledgeTools } from "./tools.js";
import { KnowledgeDependencyReceipts } from "./dependency-receipts.js";
import { editingReminder } from "./editing-reminder.js";
import { applyWikiEdits } from "./wiki-edit.js";

let db: Database.Database;
let service: KnowledgeService;
let tools: ToolHandle[];
const invocation = { sessionId: "receipt-session", messageId: "receipt-message" };
const markup = '<claim id="shelves" refs="source:manual">The cabinet has three shelves.</claim>';
const proposal = {
  id: "cabinet",
  kind: "wiki" as const,
  title: "Cabinet",
  markdown: markup,
  expectedRevision: 1,
};

beforeEach(() => {
  db = new Database(":memory:");
  db.exec(
    "CREATE TABLE documents(id TEXT PRIMARY KEY,content TEXT,content_hash TEXT); INSERT INTO documents VALUES('manual','The cabinet has three shelves. Blue labels mark the upper shelf.','v1')",
  );
  createBriefsStorageTables(db);
  createKnowledgeTables(db);
  createKnowledgeWorkTables(db);
  service = new KnowledgeService({
    tasksEnabled: () => true,
    db,
    writeGate: directKnowledgeGate(db),
    getSettings: () => resolveBrainSettings(),
    clock: () => 10,
    log: createLogger("test:dependency-receipts"),
  });
  saveKnowledgeNode(
    db,
    { ...proposal, expectedRevision: 0, inputVersions: { "source:manual": "v1" } },
    1,
  );
  tools = buildKnowledgeTools(service, { runId: "run" });
});
afterEach(() => {
  vi.restoreAllMocks();
  db.close();
});
const call = (name: string, args: unknown, entries = tools) =>
  entries.find((tool) => tool.name === name)!.invoke(args, invocation);
const fetchEditing = () => call("knowledge_fetch", { id: "cabinet", editing: true });

it("inherits unchanged claims from a transaction-consistent editing read without copying source hashes", async () => {
  const original = service.fetch.bind(service);
  vi.spyOn(service, "fetch").mockImplementation((...args) => {
    expect(db.inTransaction).toBe(true);
    return original(...args);
  });
  await fetchEditing();
  expect(await call("knowledge_save", { node: proposal })).toMatchObject({
    kind: "structured",
    data: { node: { revision: 2 } },
  });
  // A successful write alone does not grant a replacement baseline.
  expect(
    await call("knowledge_save", { node: { ...proposal, expectedRevision: 2 } }),
  ).toMatchObject({ kind: "error", code: "revision_conflict" });
});

it.each(["normal", "list", "history", "another-run"])(
  "does not inherit from %s reads",
  async (mode) => {
    if (mode === "normal") await call("knowledge_fetch", { id: "cabinet" });
    if (mode === "list") await call("knowledge_list", { kind: "wiki" });
    if (mode === "history") await call("knowledge_history", { id: "cabinet", revision: 1 });
    if (mode === "another-run") {
      await fetchEditing();
      tools = buildKnowledgeTools(service, { runId: "successor" });
    }
    expect(await call("knowledge_save", { node: proposal })).toMatchObject({
      kind: "error",
      code: "revision_conflict",
      message: expect.stringContaining('Missing dependency version for "source:manual"'),
    });
  },
);

it("requires a read for a new use of a ref even when an unchanged claim uses the same ref", async () => {
  await fetchEditing();
  const changed = {
    ...proposal,
    markdown:
      markup + '<claim id="labels" refs="source:manual">Blue labels mark the upper shelf.</claim>',
  };
  expect(await call("knowledge_save", { node: changed })).toMatchObject({
    kind: "error",
    code: "revision_conflict",
  });
  expect(await call("knowledge_reference", { ref: "source:manual" })).toMatchObject({
    kind: "structured",
  });
  expect(await call("knowledge_save", { node: changed })).toMatchObject({
    kind: "structured",
    data: { node: { revision: 2 } },
  });
});

it("does not replace an explicit stale override with a newer reference receipt", async () => {
  await fetchEditing();
  await call("knowledge_reference", { ref: "source:manual" });
  expect(
    await call("knowledge_save", {
      node: { ...proposal, inputVersions: { "source:manual": "stale" } },
    }),
  ).toMatchObject({
    kind: "error",
    code: "revision_conflict",
    message: expect.stringContaining("Stale dependency version"),
  });
  expect(getKnowledgeNode(db, "cabinet")?.revision).toBe(1);
});

it.each(["baseline", "reference", "verifier"])(
  "refuses source changes after the %s read boundary",
  async (boundary) => {
    await fetchEditing();
    if (boundary === "reference") await call("knowledge_reference", { ref: "source:manual" });
    if (boundary === "verifier")
      service.deps.getEntailmentVerifier = async () => ({
        async verify() {
          db.exec("UPDATE documents SET content_hash='v2' WHERE id='manual'");
          return { label: "entailment" as const, probability: 1 };
        },
        dispose() {},
      });
    else db.exec("UPDATE documents SET content_hash='v2' WHERE id='manual'");
    expect(await call("knowledge_save", { node: proposal })).toMatchObject({
      kind: "error",
      code: "revision_conflict",
    });
    expect(getKnowledgeNode(db, "cabinet")?.revision).toBe(1);
  },
);

it("does not inherit after moving unchanged text under a new ancestor", async () => {
  await fetchEditing();
  const nested = '<claim id="scope" refs="">' + markup + "</claim>";
  expect(await call("knowledge_save", { node: { ...proposal, markdown: nested } })).toMatchObject({
    kind: "error",
    code: "revision_conflict",
  });
});

it.each([
  { modality: "reported" },
  { epistemicStatus: "unsupported" },
  { supportLogic: "any" },
  { attribution: "A fictional archivist" },
  { validFrom: 1 },
  { validUntil: 2 },
  { relations: { "source:manual": "context" } },
])("requires evidence read when effective claim state changes: %j", async (state) => {
  await fetchEditing();
  expect(
    await call("knowledge_save", { node: { ...proposal, claims: [{ id: "shelves", ...state }] } }),
  ).toMatchObject({ kind: "error", code: "revision_conflict" });
});

it("treats explicit default semantic state like the baseline while keeping explicit null clearing distinct", async () => {
  await fetchEditing();
  expect(
    await call("knowledge_save", {
      node: {
        ...proposal,
        claims: [
          {
            id: "shelves",
            modality: "observation",
            attribution: null,
            validFrom: null,
            validUntil: null,
            supportLogic: "all",
            epistemicStatus: "asserted",
          },
        ],
      },
    }),
  ).toMatchObject({ kind: "structured" });
  saveKnowledgeNode(
    db,
    {
      ...proposal,
      expectedRevision: 2,
      inputVersions: { "source:manual": "v1" },
      claims: [{ id: "shelves", attribution: "A fictional archivist" }],
    },
    12,
  );
  await fetchEditing();
  expect(
    await call("knowledge_save", {
      node: { ...proposal, expectedRevision: 3, claims: [{ id: "shelves", attribution: null }] },
    }),
  ).toMatchObject({ kind: "error", code: "revision_conflict" });
});

it("does not trust guessed node revisions or privacy-hidden baselines", async () => {
  await fetchEditing();
  saveKnowledgeNode(
    db,
    {
      ...proposal,
      expectedRevision: 1,
      inputVersions: { "source:manual": "v1" },
      title: "Updated cabinet",
    },
    12,
  );
  expect(
    await call("knowledge_save", { node: { ...proposal, expectedRevision: 2 } }),
  ).toMatchObject({ kind: "error", code: "revision_conflict" });
  db.exec("INSERT INTO knowledge_node_tombstones(id,deleted_at) VALUES('cabinet',13)");
  expect(await fetchEditing()).toMatchObject({ kind: "structured", data: null });
  expect(await call("knowledge_save", { node: proposal })).toMatchObject({
    kind: "error",
    code: "reference_invalid",
  });
});

it("retains an otherwise fitting editing read at the exact snapshot byte limit", () => {
  const snapshot = service.editingSnapshot("cabinet")!;
  const receipts = new KnowledgeDependencyReceipts({
    snapshots: 1,
    snapshotBytes: Buffer.byteLength(JSON.stringify(snapshot)),
    references: 1,
  });
  receipts.rememberEditing(snapshot, "reader");
  expect(receipts.editingRead("cabinet")).toEqual(snapshot.node);
  expect(receipts.complete(proposal).inputVersions).toEqual({ "source:manual": "v1" });
});

it("ties a paged reminder to the retained snapshot and original audience", () => {
  const snapshot = service.editingSnapshot("cabinet")!;
  const receipts = new KnowledgeDependencyReceipts({
    snapshots: 1,
    snapshotBytes: 100_000,
    references: 2,
  });
  const matches = () => receipts.matchesPagedEditing(snapshot, "reader");
  receipts.rememberEditing(snapshot);
  expect(matches()).toBe(false);
  receipts.rememberEditing(snapshot, "reader");
  expect(matches()).toBe(true);
  expect(receipts.matchesPagedEditing(snapshot, "other")).toBe(false);
  expect(receipts.matchesPagedEditing({ ...snapshot, dependencies: [] }, "reader")).toBe(false);
  receipts.rememberEditing({ ...snapshot, node: { ...snapshot.node, id: "other" } }, "reader");
  expect(matches()).toBe(false);
});

it("replays a whole qualified tree or no markup within the serialized budget", () => {
  const { node } = service.editingSnapshot("cabinet")!;
  const outer =
    '<claim id="plan" refs="">If approved, ' +
    markup +
    '<claim id="key" refs="source:manual">Use the blue key.</claim></claim>';
  node.markdown = "Archive\n" + outer + "\nFurther notes.";
  const result = z
    .object({ claimId: z.string(), taggedClaim: z.string() })
    .parse(editingReminder(node, "shelves", 1200));
  expect(result).toEqual({ claimId: "plan", taggedClaim: outer });
  const changed = applyWikiEdits(node.markdown, [
    {
      op: "replace_claim",
      claimId: result.claimId,
      markdown: result.taggedClaim.replace("three shelves", "four shelves"),
    },
  ]);
  expect(changed.markdown).toBe(node.markdown.replace("three shelves", "four shelves"));
  expect(editingReminder(node, "absent", 1200)).toMatchObject({
    focus: expect.stringContaining("not found"),
  });
  expect(editingReminder(node, "plan", 40)).toBeUndefined();
  node.markdown = node.markdown
    .replace("Archive\n", "")
    .replace("If approved,", '"🌐"\\'.repeat(400));
  expect(editingReminder(node, "shelves", 1200)).toMatchObject({
    focus: expect.stringContaining("too large"),
  });
  expect(editingReminder(node, "shelves", 1200)).not.toHaveProperty("taggedClaim");
  node.markdown = '<claim id="plan" refs="">Unclosed';
  expect(editingReminder(node, "shelves", 1200)).toBeUndefined();
});

it("evicts bounded receipt data rather than inventing versions", () => {
  const snapshot = service.editingSnapshot("cabinet")!;
  const receipts = new KnowledgeDependencyReceipts({
    snapshots: 1,
    snapshotBytes: 100_000,
    references: 1,
  });
  receipts.rememberEditing(snapshot);
  expect(receipts.complete(proposal).inputVersions).toEqual({ "source:manual": "v1" });
  receipts.rememberEditing({ ...snapshot, node: { ...snapshot.node, id: "second" } });
  expect(receipts.complete(proposal).inputVersions).toEqual({});
  receipts.rememberReference(service.reference("source:manual"));
  receipts.rememberReference({ ...service.reference("source:manual"), ref: "source:second" });
  expect(receipts.complete(proposal).inputVersions).toEqual({});
  const tooSmall = new KnowledgeDependencyReceipts({
    snapshots: 1,
    snapshotBytes: 1,
    references: 1,
  });
  tooSmall.rememberEditing(snapshot);
  expect(tooSmall.complete(proposal).inputVersions).toEqual({});
});

it("delivers a large editing snapshot intact through model serialization and inherits its many versions", async () => {
  const versions: Record<string, string> = {};
  const sections = Array.from({ length: 70 }, (_, index) => {
    const id = `shelf_${index}`;
    const text =
      `Shelf ${index} carries label ${index}. ` + "Archive reference information. ".repeat(12);
    db.prepare("INSERT INTO documents VALUES(?,?,?)").run(id, text, "v1");
    versions[`source:${id}`] = "v1";
    return `<claim id="s${index}" refs="source:${id}">${text}</claim>`;
  }).join("\n");
  saveKnowledgeNode(
    db,
    {
      ...proposal,
      id: "archive",
      expectedRevision: 0,
      markdown: sections,
      inputVersions: versions,
    },
    2,
  );
  const read = await call("knowledge_fetch", { id: "archive", editing: true });
  const delivered = JSON.parse(serializeToolResultForModel(read));
  expect(delivered).toEqual(read);
  expect(delivered.data.markdown).toBe(sections);
  expect(sections.length).toBeGreaterThan(24_000);
  expect(
    await call("knowledge_save", { node: { ...proposal, id: "archive", markdown: sections } }),
  ).toMatchObject({ kind: "structured", data: { node: { revision: 2 } } });
});

it("keeps explicit inputVersions mandatory for scoped canonical tools", () => {
  const scoped = buildKnowledgeTools(service, { runId: "scoped", scopedOwnersOnly: true });
  expect(
    scoped
      .find((tool) => tool.name === "loop_synthesis_save")!
      .schema.safeParse({ id: "loop", title: "Loop", markdown: markup, expectedRevision: 1 })
      .success,
  ).toBe(false);
});

it("rejects partial editing snapshots and does not promote failed reference reads", async () => {
  const snapshot = service.editingSnapshot("cabinet")!;
  const receipts = new KnowledgeDependencyReceipts();
  receipts.rememberEditing({
    ...snapshot,
    node: { ...snapshot.node, contentTruncated: true },
  } as typeof snapshot);
  expect(receipts.complete(proposal).inputVersions).toEqual({});
  expect(await call("knowledge_reference", { ref: "source:absent" })).toMatchObject({
    kind: "error",
  });
  expect(await call("knowledge_save", { node: proposal })).toMatchObject({
    kind: "error",
    code: "revision_conflict",
  });
});

it("captures reference text and version inside the same transaction", async () => {
  const original = service.reference.bind(service);
  vi.spyOn(service, "reference").mockImplementation((ref) => {
    expect(db.inTransaction).toBe(true);
    return original(ref);
  });
  expect(await call("knowledge_reference", { ref: "source:manual" })).toMatchObject({
    kind: "structured",
    data: { revision: "v1" },
  });
});

it("requires a fresh ref when ancestor semantics change above an unchanged leaf", async () => {
  const nested = '<claim id="scope" refs="">' + markup + "</claim>";
  saveKnowledgeNode(
    db,
    {
      ...proposal,
      expectedRevision: 1,
      markdown: nested,
      inputVersions: { "source:manual": "v1" },
    },
    2,
  );
  await fetchEditing();
  expect(
    await call("knowledge_save", {
      node: {
        ...proposal,
        expectedRevision: 2,
        markdown: nested,
        claims: [{ id: "scope", modality: "reported" }],
      },
    }),
  ).toMatchObject({ kind: "error", code: "revision_conflict" });
});

it("does not inherit after an explicit empty relation map changes prior context to default support", async () => {
  saveKnowledgeNode(
    db,
    {
      ...proposal,
      expectedRevision: 1,
      inputVersions: { "source:manual": "v1" },
      claims: [{ id: "shelves", relations: { "source:manual": "context" } }],
    },
    2,
  );
  await fetchEditing();
  expect(
    await call("knowledge_save", {
      node: { ...proposal, expectedRevision: 2, claims: [{ id: "shelves", relations: {} }] },
    }),
  ).toMatchObject({ kind: "error", code: "revision_conflict" });
});

it.each([false, true])(
  "records fetched node and claim support without granting source reads (editing=%s)",
  async (editing) => {
    const original = service.fetch.bind(service);
    vi.spyOn(service, "fetch").mockImplementation((...args) => {
      expect(db.inTransaction).toBe(true);
      return original(...args);
    });
    await call("knowledge_fetch", { id: "cabinet", editing });
    const saved = await call("knowledge_save", {
      node: {
        id: "overview",
        kind: "root",
        title: "Overview",
        expectedRevision: 0,
        markdown:
          '<claim id="summary" refs="wiki:cabinet wiki:cabinet#claim:shelves">The [cabinet](wiki:cabinet) has three shelves.</claim>',
      },
    });
    expect(saved).toMatchObject({ kind: "structured", data: { node: { id: "overview" } } });
    expect(
      await call("knowledge_save", {
        node: {
          id: "overview",
          kind: "root",
          title: "Overview",
          expectedRevision: 1,
          markdown:
            '<claim id="summary" refs="source:manual">The cabinet has three shelves.</claim>',
        },
      }),
    ).toMatchObject({
      kind: "error",
      code: "revision_conflict",
      message: expect.stringContaining("Missing dependency version"),
    });
  },
);

const cabinetClaim = "wiki:cabinet#claim:shelves";
const overview = (refs = cabinetClaim) => ({
  id: "overview",
  kind: "root",
  title: "Overview",
  expectedRevision: 0,
  markdown: `<claim id="summary" refs="${refs}">The [cabinet](wiki:cabinet) has three shelves.</claim>`,
});
it("refuses quoted meaning revisions and can retry using only the delivered node read", async () => {
  const node = overview();
  await fetchEditing();
  const result = await call("knowledge_save", {
    node: { ...node, inputVersions: { [cabinetClaim]: "1" } },
  });
  expect(result).toMatchObject({
    kind: "error",
    code: "revision_conflict",
    message: expect.stringContaining("JSON numbers"),
  });
  if (result.kind === "error") {
    expect(result.message).toContain("omit");
    expect(result.message).not.toContain('knowledge_reference {"ref":');
  }
  expect(getKnowledgeNode(db, node.id)).toBeNull();
  const cold = buildKnowledgeTools(service, { runId: "cold" });
  expect(await call("knowledge_save", { node }, cold)).toMatchObject({
    kind: "error",
    code: "revision_conflict",
    message: expect.stringContaining("Missing dependency version"),
  });
  const retried = await call("knowledge_save", { node });
  expect(retried, JSON.stringify(retried)).toMatchObject({
    kind: "structured",
    data: { node: { id: node.id, revision: 1 } },
  });
});

it("requests only outstanding reads when a quoted revision accompanies an unread original", async () => {
  await fetchEditing();
  const result = await call("knowledge_save", {
    node: {
      ...overview(`${cabinetClaim} source:manual`),
      inputVersions: { [cabinetClaim]: "1" },
    },
  });
  expect(result).toMatchObject({
    kind: "error",
    code: "revision_conflict",
    message: expect.stringContaining('knowledge_reference {"ref":"source:manual"}'),
  });
  if (result.kind === "error") expect(result.message).toContain("JSON numbers");
});

it.each(["01", "9", 9])(
  "still requests a real read for a stale or noncanonical override %s",
  async (version) => {
    await fetchEditing();
    const result = await call("knowledge_save", {
      node: { ...overview(), inputVersions: { [cabinetClaim]: version } },
    });
    expect(result).toMatchObject({
      kind: "error",
      code: "revision_conflict",
      message: expect.stringContaining('knowledge_reference {"ref":"wiki:cabinet#claim:shelves"}'),
    });
    expect(getKnowledgeNode(db, "overview")).toBeNull();
  },
);

it("never accepts numeric versions for opaque source revisions, even after reading the source", async () => {
  db.exec("UPDATE documents SET content_hash='7' WHERE id='manual'");
  await call("knowledge_reference", { ref: "source:manual" });
  const result = await call("knowledge_save", {
    node: { ...proposal, inputVersions: { "source:manual": 7 } },
  });
  expect(result).toMatchObject({
    kind: "error",
    code: "revision_conflict",
    message: expect.stringContaining("opaque strings"),
  });
  expect(getKnowledgeNode(db, proposal.id)?.revision).toBe(1);
});

it("keeps fetched meaning receipts stale and preserves explicit overrides", () => {
  const receipts = new KnowledgeDependencyReceipts();
  const node = service.fetch("cabinet", true)!;
  receipts.rememberNode(node);
  const input = {
    ...proposal,
    id: "overview",
    kind: "root" as const,
    expectedRevision: 0,
    markdown: '<claim id="summary" refs="wiki:cabinet#claim:shelves">Cabinet summary.</claim>',
  };
  const observed = node.claims[0]!.meaningRevision;
  node.claims[0]!.meaningRevision += 1;
  expect(receipts.complete(input).inputVersions).toEqual({
    "wiki:cabinet#claim:shelves": observed,
  });
  expect(
    receipts.complete({ ...input, inputVersions: { "wiki:cabinet#claim:shelves": 99 } })
      .inputVersions,
  ).toEqual({ "wiki:cabinet#claim:shelves": 99 });
  const truncated = new KnowledgeDependencyReceipts();
  const partial = { ...node, contentTruncated: true };
  truncated.rememberNode(partial);
  expect(truncated.complete(input).inputVersions).toEqual({});
});

it("retains omitted canonical owner identity only from the exact editing snapshot", async () => {
  createOpenLoop(
    db,
    {
      id: "assembly",
      createdByRun: "fixture",
      title: "Assemble cabinet",
      description: "The cabinet has three shelves.",
      confidence: 0.8,
      importance: 0.4,
      docs: ["manual"],
    },
    1,
  );
  const node = convertKnowledgeOwner(db, "loop", "assembly", 2).node;
  await call("knowledge_fetch", { id: node.id, editing: true });
  const input = {
    node: {
      id: node.id,
      kind: node.kind,
      title: node.title,
      markdown: node.markdown,
      expectedRevision: node.revision,
    },
  };
  expect(await call("knowledge_save", input)).toMatchObject({
    kind: "structured",
    data: { node: { ownerId: node.id, revision: node.revision + 1 } },
  });
  expect(await call("knowledge_save", input)).toMatchObject({
    kind: "error",
    code: "revision_conflict",
  });
});

it.each([
  "absent",
  "different-id",
  "different-kind",
  "different-revision",
  "evicted",
  "truncated",
  "explicit-null",
  "explicit-other",
])("does not repair owner identity from %s input", (mode) => {
  const receipt = new KnowledgeDependencyReceipts({
    snapshots: 1,
    snapshotBytes: 2 * 1024 * 1024,
    references: 8,
  });
  const snapshot = service.editingSnapshot("cabinet")!;
  const owned = {
    ...snapshot,
    node: { ...snapshot.node, kind: "loop" as const, ownerId: "cabinet" },
  };
  const observed =
    mode === "truncated" ? { ...owned, node: { ...owned.node, contentTruncated: true } } : owned;
  if (mode !== "absent") receipt.rememberEditing(observed);
  if (mode === "evicted")
    receipt.rememberEditing({ ...owned, node: { ...owned.node, id: "other", ownerId: "other" } });
  const input = {
    ...proposal,
    kind: mode === "different-kind" ? ("observation" as const) : ("loop" as const),
    ...(mode === "different-id" ? { id: "other" } : {}),
    ...(mode === "different-revision" ? { expectedRevision: 2 } : {}),
    ...(mode === "explicit-null" ? { ownerId: null } : {}),
    ...(mode === "explicit-other" ? { ownerId: "other" } : {}),
  };
  expect(receipt.complete(input).ownerId).toBe(input.ownerId);
});
