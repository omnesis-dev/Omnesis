// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Database from "better-sqlite3";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { z } from "zod";
import { CodexReadDeliveries } from "@omnesis/agent/src/codex-app-server-reads.js";
import { createFetchManyTool } from "@omnesis/agent/src/tools/fetch-many.js";
import { createLogger } from "@omnesis/core";
import { resolveBrainSettings } from "../config.js";
import { decisionPayloadErasureGeneration } from "../decision-payload.js";
import { createBrainSourceFence } from "../source-exclusion.js";
import { createBriefsStorageTables } from "../storage/schema.js";
import { KnowledgeDependencyReceipts } from "./dependency-receipts.js";
import { KnowledgeEngine } from "./engine.js";
import { SOURCE_READ_PROGRESS_CHARS } from "./engine-frontier.js";
import { FrontierEditingReceipts } from "./frontier-editing-receipts.js";
import { createKnowledgeTables } from "./schema.js";
import { registerKnowledgeEvidence, saveKnowledgeNode } from "./storage.js";
import { recordSourceUse, usedPageSources } from "./source-use.js";
import { KnowledgeService } from "./service.js";
import { buildKnowledgeTools } from "./tools.js";
import { createKnowledgeWorkTables } from "./work-schema.js";
import { directKnowledgeGate } from "./writer.js";
import {
  createKnowledgeSourceReadGuard,
  withKnowledgeSourceReadReceipts,
} from "./source-read-receipts.js";
import type { ToolContext, ToolHandle } from "@omnesis/agent";
import type { ToolResult } from "@omnesis/core";

let db: Database.Database;

const body = "A complete source body with a final sentence.";
const context = { sessionId: "test", messageId: "test" };
const completion = { id: "source:doc", inputFingerprint: "fp", phases: [] };
beforeEach(() => {
  db = new Database(":memory:");
  db.exec("CREATE TABLE documents(id TEXT PRIMARY KEY,content TEXT,content_hash TEXT)");
  db.prepare("INSERT INTO documents VALUES('doc',?,'v1')").run(body);
  createKnowledgeTables(db);
});
afterEach(() => db.close());
function fixture(
  options: {
    requireObservationReads?: boolean;
    excluded?: string[];
    truncated?: boolean;
    sourceRevision?: () => string;
    stamp?: () => string;
    fetch?: () => Promise<ToolResult>;
    reference?: string;
    referenceResult?: ToolResult;
    proposal?: ToolResult | Promise<ToolResult>;
    recorded?: string[];
    extraTools?: ToolHandle[];
    organization?: { sourceIds: string[]; readyToComplete: boolean };
  } = {},
) {
  const settled = vi.fn(async (): Promise<ToolResult> => ({
    kind: "structured",
    resultType: "done",
    data: true,
  }));
  const definitions: Array<[string, ToolHandle["invoke"]]> = [
    [
      "knowledge_next_frontier",
      async () => ({
        kind: "structured",
        resultType: "frontier",
        data: {
          ...(options.organization ? { organization: options.organization } : {}),
          items: [
            {
              ...completion,
              inputFingerprint: options.stamp?.() ?? completion.inputFingerprint,
              source: {
                id: "doc",
                contentHash: "v1",
                sourceRevision: options.sourceRevision?.(),
                content: options.truncated === false ? body : body.slice(0, 8),
                contentTruncated: options.truncated !== false,
              },
            },
          ],
        },
      }),
    ],
    ["fetch_many", options.fetch ?? (async () => fetched(body))],
    [
      "knowledge_reference",
      async () =>
        options.referenceResult ?? {
          kind: "structured",
          resultType: "reference",
          data: {
            ref: options.reference ?? "source:doc",
            revision: "v1",
            text: options.reference ? body.slice(0, 8) : body,
          },
        },
    ],
    [
      "knowledge_propose_page",
      async (_args, ctx) => {
        const result = await options.proposal;
        recordSourceUse(ctx)?.(options.recorded ?? ["doc"]);
        return result ?? { kind: "error" as const, code: "conflict", message: "declined" };
      },
    ],
    ["knowledge_discovery_complete", settled],
    ["observation_note", settled],
  ];
  const guard = createKnowledgeSourceReadGuard(db, {
    requireObservationReads: options.requireObservationReads === true,
    sourceFence: createBrainSourceFence(db, () => options.excluded ?? []),
  });
  const tools = guard.wrap([
    ...(options.extraTools ?? []),
    ...definitions.map(([name, invoke]) => ({
      name,
      mutates: name === "knowledge_propose_page",
      description: name,
      schema: z.unknown(),
      invoke,
    })),
  ]);
  return {
    settled,
    routeRevision: guard.routeRevision,
    invoke: (name: string, args: unknown = {}, delivery: Partial<ToolContext> = {}) =>
      tools.find((t) => t.name === name)!.invoke(args, { ...context, ...delivery }),
  };
}
function pageFixture() {
  createBriefsStorageTables(db);
  createKnowledgeWorkTables(db);
  db.exec("INSERT INTO documents VALUES('other','Registration opens at noon.','v2')");
  const service = new KnowledgeService({
    db,
    log: createLogger("knowledge-edit-test"),
    clock: () => 10,
    getSettings: () => resolveBrainSettings(),
    writeGate: directKnowledgeGate(db),
    tasksEnabled: () => true,
  });
  const read = async (runId = "run") => {
    const run = fixture({ truncated: false, extraTools: buildKnowledgeTools(service, { runId }) });
    await run.invoke("knowledge_next_frontier");
    return run;
  };
  return { service, read };
}
it("credits a page proposal only in the run that created it", async () => {
  const { read } = pageFixture();
  const propose = async (runId: string, evidenceVersions: Record<string, string>) => {
    const { invoke } = await read(runId);
    await invoke("knowledge_list", { kind: "wiki" });
    await invoke("knowledge_candidates");
    const result = await invoke("knowledge_propose_page", {
      identityKey: "workshop",
      title: "Workshop",
      scope: "Workshop requirements",
      evidenceVersions,
    });
    expect(result).toMatchObject({ kind: "structured", data: { evidenceIds: ["doc"] } });
    return invoke("knowledge_discovery_complete", { ...completion, review: "use" });
  };
  expect(await propose("first", { doc: "v1" })).toMatchObject({ kind: "structured" });
  expect(await propose("second", { other: "v2" })).toMatchObject({ code: "source_use_required" });
  expect(await propose("third", { doc: "v1" })).toMatchObject({ code: "source_use_required" });
});
it.each(["knowledge_save", "knowledge_edit"])(
  "%s leaves an untouched claim's source review open",
  async (tool) => {
    const { service, read } = pageFixture();
    const node = {
      id: "workshop",
      title: "Workshop requirements",
      kind: "wiki" as const,
      markdown:
        '<claim id="c" refs="source:doc">A complete source body.</claim>\n<claim id="r" refs="source:other">Registration opens.</claim>',
      inputVersions: { "source:doc": "v1", "source:other": "v2" },
    };
    await service.save({ ...node, expectedRevision: 0 });
    const { invoke } = await read();
    await invoke("knowledge_fetch", { id: node.id, editing: true });
    const edit = {
      op: "replace_text",
      old: "Registration opens.",
      new: "Registration opens at noon.",
    };
    const change =
      tool === "knowledge_save"
        ? { ...node, expectedRevision: 1 }
        : { id: node.id, edits: [edit], inputVersions: node.inputVersions };
    const result = await invoke(tool, { node: change });
    expect(result).toMatchObject({ kind: "structured", data: { node: { revision: 2 } } });
    expect(result).not.toHaveProperty("data.pendingDiscovery");
    expect(
      await invoke("knowledge_discovery_complete", { ...completion, review: "use" }),
    ).toMatchObject({ code: "source_use_required" });
  },
);
it("accepts the sources of a saved wiki edit even though the tool omits its markdown", async () => {
  const { service, read } = pageFixture();
  await service.save({
    id: "workshop",
    title: "Workshop requirements",
    kind: "wiki",
    expectedRevision: 0,
    markdown: '<claim id="c" refs="source:doc">A complete source body.</claim>',
    inputVersions: { "source:doc": "v1" },
  });
  const { invoke, settled } = await read();
  expect(await invoke("knowledge_fetch", { id: "workshop", editing: true })).toMatchObject({
    kind: "structured",
  });
  const complete = () => invoke("knowledge_discovery_complete", { ...completion, review: "use" });
  expect(await complete()).toMatchObject({ code: "source_use_required" });
  const edit = (old: string) =>
    invoke("knowledge_edit", {
      node: {
        id: "workshop",
        inputVersions: { "source:doc": "v1" },
        edits: [{ op: "replace_text", old, new: body }],
      },
    });
  expect(await edit("Missing passage")).toMatchObject({ kind: "error" });
  expect(await complete()).toMatchObject({ code: "source_use_required" });
  const result = await edit("A complete source body.");
  expect(result, JSON.stringify(result)).toMatchObject({
    kind: "structured",
    data: { node: { revision: 2 }, pendingDiscovery: [{ id: "source:doc" }] },
  });
  expect(result).not.toHaveProperty("data.node.markdown");
  expect(await complete()).toMatchObject({ kind: "structured" });
  expect(settled).toHaveBeenCalledTimes(1);
});
it("requires an action only for an explicit standalone use, after current delivery", async () => {
  const { invoke, settled } = fixture({ truncated: false });
  const intent = { ...completion, review: "use" };
  await invoke("knowledge_next_frontier");
  expect(await invoke("knowledge_discovery_complete", intent)).toMatchObject({
    code: "source_use_required",
  });
  expect(settled).not.toHaveBeenCalled();
  await invoke("knowledge_propose_page", {});
  expect(await invoke("knowledge_discovery_complete", intent)).toMatchObject({
    code: "source_use_required",
  });
  expect(
    await invoke("knowledge_discovery_complete", { ...intent, targets: ["wiki"] }),
  ).toMatchObject({ kind: "structured" });
  for (const review of [undefined, "unchanged", "wait", "unrelated"]) {
    expect(await invoke("knowledge_discovery_complete", { ...completion, review })).toMatchObject({
      kind: "structured",
    });
  }
  expect(settled).toHaveBeenCalledTimes(5);
});
const terminal = {
  kind: "structured",
  resultType: "knowledge_discovery_complete",
  data: { id: "source:doc", settled: true, reviewedPhases: [], targetsRequested: 0 },
} as const;

it("distinguishes routing from a recorded action and refuses relabelling a settled offer", async () => {
  const { invoke, settled } = fixture({ truncated: false });
  await invoke("knowledge_next_frontier");
  const routed = { ...terminal, data: { ...terminal.data, targetsRequested: 1 } };
  settled.mockResolvedValue(routed);
  expect(
    await invoke("knowledge_discovery_complete", {
      id: completion.id,
      review: "unchanged",
      targets: ["wiki"],
    }),
  ).toEqual({
    ...routed,
    data: {
      ...routed.data,
      recordedAction: false,
      nextAction: expect.stringContaining("knowledge_next_frontier({})"),
    },
  });
  for (const args of [{ id: completion.id }, completion]) {
    expect(await invoke("knowledge_discovery_complete", { ...args, review: "use" })).toMatchObject({
      kind: "error",
      code: "revision_conflict",
      message: expect.stringContaining("already settled"),
    });
  }
  expect(settled).toHaveBeenCalledOnce();
  db.exec("UPDATE documents SET content_hash='v2'");
  expect(await invoke("knowledge_discovery_complete", completion)).toMatchObject({
    code: "source_read_required",
  });
});

it("reports an accepted action only for its source and keeps a joint decision separate", async () => {
  const { invoke, settled } = fixture({
    truncated: false,
    organization: { sourceIds: ["doc"], readyToComplete: false },
    proposal: { kind: "structured", resultType: "knowledge_propose_page", data: {} },
  });
  settled.mockResolvedValue(terminal);
  await invoke("knowledge_next_frontier");
  expect(await invoke("knowledge_propose_page")).toMatchObject({
    data: { pendingDiscovery: [{ id: "source:doc", jointDecisionPending: true }] },
  });
  expect(settled).not.toHaveBeenCalled();
  expect(await invoke("knowledge_discovery_complete", { ...completion, review: "use" })).toEqual({
    ...terminal,
    data: {
      ...terminal.data,
      recordedAction: true,
      jointDecisionPending: true,
      nextAction: expect.stringMatching(/knowledge_next_frontier.*joint decision.*done=true/),
    },
  });
});

it("does not treat a refusal, a legacy result or a different offer as a terminal receipt", async () => {
  let stamp = "first";
  const { invoke, settled } = fixture({ truncated: false, stamp: () => stamp });
  const complete = () =>
    invoke("knowledge_discovery_complete", { id: completion.id, inputFingerprint: stamp });
  await invoke("knowledge_next_frontier");
  const refusal = { kind: "error", code: "claim_invalid", message: "missing phase" } as const;
  settled.mockResolvedValueOnce(refusal);
  expect(await complete()).toEqual(refusal);
  const legacy = { kind: "structured", resultType: terminal.resultType, data: undefined } as const;
  settled.mockResolvedValueOnce(legacy);
  expect(await complete()).toEqual(legacy);
  settled.mockResolvedValue(terminal);
  expect(await complete()).toMatchObject({ data: { settled: true } });
  stamp = "next";
  await invoke("knowledge_next_frontier");
  expect(await complete()).toMatchObject({ data: { settled: true } });
  expect(settled).toHaveBeenCalledTimes(4);
});

it("cannot attach a late settlement to a replacement offer or reuse one across erasure", async () => {
  db.exec(
    "CREATE TABLE IF NOT EXISTS knowledge_decision_privacy(id INTEGER PRIMARY KEY,generation INTEGER NOT NULL); INSERT OR IGNORE INTO knowledge_decision_privacy VALUES(1,0)",
  );
  const pending = Promise.withResolvers<ToolResult>();
  const { invoke, settled } = fixture({ truncated: false });
  settled.mockImplementationOnce(() => pending.promise).mockResolvedValue(terminal);
  await invoke("knowledge_next_frontier");
  const write = invoke("knowledge_discovery_complete", completion);
  await invoke("knowledge_next_frontier");
  pending.resolve(terminal);
  expect(await write).toEqual(terminal);
  expect(await invoke("knowledge_discovery_complete", completion)).toMatchObject({
    data: { settled: true, recordedAction: false },
  });
  db.exec("UPDATE knowledge_decision_privacy SET generation=generation+1");
  await invoke("knowledge_reference");
  expect(await invoke("knowledge_discovery_complete", completion)).toMatchObject({
    code: "revision_conflict",
    message: expect.stringContaining("access changed"),
  });
  expect(settled).toHaveBeenCalledTimes(2);
  await invoke("knowledge_next_frontier");
  expect(await invoke("knowledge_discovery_complete", completion)).toMatchObject({
    data: { settled: true, recordedAction: false },
  });
});

it("accepts an action naming this source only after its read and invalidates that receipt on erasure", async () => {
  db.exec(
    "CREATE TABLE IF NOT EXISTS knowledge_decision_privacy(id INTEGER PRIMARY KEY,generation INTEGER NOT NULL); INSERT OR IGNORE INTO knowledge_decision_privacy VALUES(1,0)",
  );
  const { invoke } = fixture({
    truncated: false,
    proposal: {
      kind: "structured",
      resultType: "knowledge_propose_page",
      data: { status: "proposed", evidenceIds: ["doc"] },
    },
  });
  const intent = { ...completion, review: "use" };
  await invoke("knowledge_propose_page");
  await invoke("knowledge_next_frontier");
  expect(await invoke("knowledge_discovery_complete", intent)).toMatchObject({
    code: "source_use_required",
  });
  await invoke("knowledge_propose_page");
  await invoke("knowledge_next_frontier");
  expect(await invoke("knowledge_discovery_complete", intent)).toMatchObject({
    kind: "structured",
  });
  db.exec("UPDATE knowledge_decision_privacy SET generation=generation+1");
  await invoke("knowledge_next_frontier");
  expect(await invoke("knowledge_discovery_complete", intent)).toMatchObject({
    code: "source_use_required",
  });
});
it.each([
  { ids: ["doc"], ready: false, ok: true },
  { ids: ["doc"], ready: true, ok: false },
  { ids: ["other"], ready: false, ok: false },
])(
  "defers to an outstanding joint decision only for its own sources ($ids, ready $ready)",
  async ({ ids, ready, ok }) => {
    const { invoke } = fixture({
      truncated: false,
      organization: { sourceIds: ids, readyToComplete: ready },
    });
    await invoke("knowledge_next_frontier");
    const result = await invoke("knowledge_discovery_complete", { ...completion, review: "use" });
    expect(result.kind).toBe(ok ? "structured" : "error");
  },
);
it("does not accept an unrelated action or transfer a prior generation to an edited source", async () => {
  let revision = "v1";
  const { invoke } = fixture({
    truncated: false,
    sourceRevision: () => revision,
    proposal: {
      kind: "structured",
      resultType: "knowledge_propose_page",
      data: { status: "proposed", evidenceIds: ["doc"] },
    },
  });
  const intent = { ...completion, review: "use" };
  await invoke("knowledge_next_frontier");
  await invoke("knowledge_propose_page");
  revision = "v2";
  db.prepare("UPDATE documents SET content_hash='v2'").run();
  expect(await invoke("knowledge_discovery_complete", intent)).toMatchObject({
    code: "source_read_required",
  });
  await invoke("knowledge_next_frontier");
  expect(await invoke("knowledge_discovery_complete", intent)).toMatchObject({
    code: "source_use_required",
  });
});
it.each(["excluded", "revised", "erased", "replaced", "settled"] as const)(
  "keeps a committed write but withholds advice if the source was %s during the call",
  async (change) => {
    db.exec(`
      ALTER TABLE documents ADD COLUMN source_id TEXT DEFAULT 'files:archive';
      CREATE TABLE IF NOT EXISTS knowledge_decision_privacy(id INTEGER PRIMARY KEY,generation INTEGER NOT NULL);
      INSERT OR IGNORE INTO knowledge_decision_privacy VALUES(1,0)`);
    const excluded: string[] = [];
    const proposal = Promise.withResolvers<ToolResult>();
    const { invoke, settled } = fixture({ truncated: false, excluded, proposal: proposal.promise });
    settled.mockResolvedValue(terminal);
    await invoke("knowledge_next_frontier");
    const pending = invoke("knowledge_propose_page");
    if (change === "excluded") excluded.push("files");
    if (change === "revised") db.exec("UPDATE documents SET content_hash='v2'");
    if (change === "erased")
      db.exec("UPDATE knowledge_decision_privacy SET generation=generation+1");
    if (change === "replaced") await invoke("knowledge_next_frontier");
    if (change === "settled") await invoke("knowledge_discovery_complete", completion);
    const accepted = {
      kind: "structured",
      resultType: "knowledge_propose_page",
      data: { status: "proposed" },
    } as const;
    proposal.resolve(accepted);
    expect(await pending).toEqual(accepted);
  },
);

it("does not turn a declined proposal into a recorded action or a discovery reminder", async () => {
  const refusal = {
    kind: "structured",
    resultType: "record.not_saved",
    data: { reason: "declined" },
  } as const;
  const { invoke } = fixture({ truncated: false, proposal: refusal });
  await invoke("knowledge_next_frontier");
  expect(await invoke("knowledge_propose_page")).toEqual(refusal);
  expect(
    await invoke("knowledge_discovery_complete", { ...completion, review: "use" }),
  ).toMatchObject({ code: "source_use_required" });
});

it("includes the unresolved source once even when a loop result has no top-level document list", async () => {
  const { invoke, settled } = fixture({
    truncated: false,
    extraTools: [
      {
        name: "open_loop_create",
        schema: z.unknown(),
        description: "test",
        mutates: true,
        async invoke(_, ctx) {
          recordSourceUse(ctx)?.(["doc", "doc", "other"]);
          return {
            kind: "structured",
            resultType: "open_loop.created",
            data: { loop: { id: "one" } },
          };
        },
      },
    ],
  });
  await invoke("knowledge_next_frontier");
  expect(await invoke("open_loop_create")).toMatchObject({
    data: { loop: { id: "one" }, pendingDiscovery: [{ id: "source:doc" }] },
  });
  expect(settled).not.toHaveBeenCalled();
});

it("preserves the actual action and its receipt when the pending list would not fit", async () => {
  const proposal = {
    kind: "structured",
    resultType: "knowledge_propose_page",
    data: { status: "proposed" },
  } as const;
  const { invoke, settled } = fixture({ truncated: false, proposal });
  settled.mockResolvedValue(terminal);
  await invoke("knowledge_next_frontier");
  const limit = JSON.stringify(proposal.data).length;
  expect(
    await invoke(
      "knowledge_propose_page",
      {},
      { structuredReadDelivery: { maxCharacters: limit, stage: vi.fn() } },
    ),
  ).toEqual(proposal);
  expect(
    await invoke("knowledge_discovery_complete", { ...completion, review: "use" }),
  ).toMatchObject({ data: { recordedAction: true, settled: true } });
});

it("does not backdate a concurrent first read to an in-flight proposal", async () => {
  const proposal = Promise.withResolvers<ToolResult>();
  const { invoke, settled } = fixture({ truncated: false, proposal: proposal.promise });
  const write = invoke("knowledge_propose_page");
  await invoke("knowledge_next_frontier");
  proposal.resolve({
    kind: "structured",
    resultType: "knowledge_propose_page",
    data: { status: "proposed", evidenceIds: ["doc"] },
  });
  await write;
  expect(
    await invoke("knowledge_discovery_complete", { ...completion, review: "use" }),
  ).toMatchObject({ code: "source_use_required" });
  expect(settled).not.toHaveBeenCalled();
});
it("ignores unrelated writes, including plausible evidence in a tool response", async () => {
  const { invoke, settled } = fixture({
    truncated: false,
    recorded: ["unrelated"],
    proposal: {
      kind: "structured",
      resultType: "knowledge_propose_page",
      data: { evidenceIds: ["doc"] },
    },
  });
  await invoke("knowledge_next_frontier");
  await invoke("knowledge_propose_page");
  expect(
    await invoke("knowledge_discovery_complete", { ...completion, review: "use" }),
  ).toMatchObject({ code: "source_use_required" });
  expect(settled).not.toHaveBeenCalled();
});
it("credits quoted originals and version repairs only on the matching revision", () => {
  db.exec("INSERT INTO documents VALUES('other','Registration opens at noon.','v1')");
  const evidence = registerKnowledgeEvidence(
    db,
    { documentId: "doc", contentHash: "v1", quote: "complete source body" },
    10,
  );
  const ref = "source:doc#evidence:" + evidence.id;
  const node = {
    id: "workshop",
    title: "Workshop",
    kind: "wiki" as const,
    markdown: `<claim id="c" refs="${ref}">source:spurious</claim>\n<claim id="r" refs="source:other">Registration opens.</claim>`,
  };
  const save = (expectedRevision: number, version: string) =>
    saveKnowledgeNode(
      db,
      { ...node, expectedRevision, inputVersions: { [ref]: "v1", "source:other": version } },
      10 + expectedRevision,
    );
  const first = save(0, "v1");
  expect(usedPageSources(db, first.node).sort()).toEqual(["doc", "other"]);
  db.exec("UPDATE documents SET content_hash='v2' WHERE id='other'");
  const second = save(1, "v2");
  expect(usedPageSources(db, first.node)).toEqual([]);
  expect(usedPageSources(db, second.node)).toEqual(["other"]);
});

function fetched(content: string): ToolResult {
  return {
    kind: "document.batch",
    items: [
      {
        kind: "document",
        ref: { documentId: "doc", sourceId: "fictional", sourceType: "fictional" },
        document: { id: "doc", content },
      },
    ],
  };
}
it("never credits a ranged read past the end of an empty original", async () => {
  db.prepare("UPDATE documents SET content='' WHERE id='doc'").run();
  const empty = fetched("");
  if (empty.kind !== "document.batch" || empty.items[0]?.kind !== "document")
    throw new Error("invalid fixture");
  const past = {
    ...empty,
    items: [
      {
        ...empty.items[0],
        document: {
          ...empty.items[0].document,
          contentRange: {
            offset: 3,
            returnedCharacters: 0,
            totalCharacters: 0,
            truncated: true,
            endOfDocument: true,
          },
        },
      },
    ],
  };
  let answer: ToolResult = past;
  const f = fixture({ fetch: async () => answer });
  await f.invoke("fetch_many", { documents: [{ documentId: "doc", contentOffset: 3 }] });
  expect(f.routeRevision("doc")).toBeUndefined();
  answer = empty;
  await f.invoke("fetch_many", { documents: [{ documentId: "doc" }] });
  expect(f.routeRevision("doc")).toBe("v1");
});
it("refuses truncated interpretation until a full actual fetch, without invoking completion", async () => {
  const f = fixture();
  await f.invoke("knowledge_next_frontier");
  expect(await f.invoke("knowledge_discovery_complete", completion)).toMatchObject({
    kind: "error",
    code: "source_read_required",
    message: expect.stringContaining('"doc"'),
  });
  expect(f.settled).not.toHaveBeenCalled();
  await f.invoke("fetch_many", { documents: [{ documentId: "doc" }] });
  expect(await f.invoke("knowledge_discovery_complete", completion)).toMatchObject({
    kind: "structured",
  });
  expect(f.settled).toHaveBeenCalledOnce();
});
it.each(["offer", "reference"])("accepts a complete %s at the offered generation", async (read) => {
  const f = fixture({ truncated: read !== "offer" });
  await f.invoke("knowledge_next_frontier");
  if (read === "reference") await f.invoke("knowledge_reference", { ref: "source:doc" });
  expect(await f.invoke("knowledge_discovery_complete", completion)).toMatchObject({
    kind: "structured",
  });
});
it.each(["knowledge_next_frontier", "knowledge_reference"])(
  "requires actual delivery before a %s grants source or offer authority",
  async (name) => {
    const f = fixture({
      truncated: name !== "knowledge_next_frontier",
      requireObservationReads: true,
    });
    if (name === "knowledge_reference") await f.invoke("knowledge_next_frontier");
    const staged: Array<{ data: object; commit: () => void }> = [];
    const result = await f.invoke(
      name,
      {},
      {
        structuredReadDelivery: {
          maxCharacters: 45_000,
          stage: (data, commit) => staged.push({ data, commit }),
        },
      },
    );
    if (result.kind !== "structured") throw new Error("Expected a structured read");
    if (name === "knowledge_next_frontier")
      expect(result.data).toMatchObject({ items: [{ sourceRead: { status: "complete" } }] });
    expect(await f.invoke("knowledge_discovery_complete", completion)).toMatchObject({
      code: name === "knowledge_next_frontier" ? "revision_conflict" : "source_read_required",
    });
    expect(await f.invoke("observation_note", { citations: ["doc"] })).toMatchObject({
      code: "source_read_required",
    });
    for (const { data, commit } of staged) {
      expect(data).toBe(result.data);
      commit();
    }
    expect(await f.invoke("knowledge_discovery_complete", completion)).toMatchObject({
      kind: "structured",
    });
  },
);
it.each(["partial", "failed", "changed", "withdrawn", "unrequested"])(
  "does not bless a %s fetch",
  async (mode) => {
    const f = fixture({
      fetch: async () => {
        if (mode === "failed") return { kind: "error", code: "not_found", message: "Missing" };
        if (mode === "changed") db.prepare("UPDATE documents SET content_hash='v2'").run();
        if (mode === "withdrawn")
          db.prepare(
            "INSERT INTO knowledge_source_revisions(document_id,content_hash,deleted,updated_at) VALUES('doc','v1',1,1)",
          ).run();
        return fetched(mode === "partial" ? body.slice(0, 8) : body);
      },
    });
    await f.invoke("knowledge_next_frontier");
    await f.invoke("fetch_many", {
      documents: [{ documentId: mode === "unrequested" ? "other" : "doc" }],
    });
    expect(await f.invoke("knowledge_discovery_complete", completion)).toMatchObject({
      code: "source_read_required",
    });
    expect(f.settled).not.toHaveBeenCalled();
  },
);
it("does not count a selected evidence passage as reading the whole source", async () => {
  const f = fixture({ reference: "source:doc#evidence:excerpt" });
  await f.invoke("knowledge_next_frontier");
  await f.invoke("knowledge_reference", { ref: "source:doc#evidence:excerpt" });
  expect(await f.invoke("knowledge_discovery_complete", completion)).toMatchObject({
    code: "source_read_required",
  });
});
it("fills an omitted stamp from one delivered offer only after a complete read", async () => {
  const f = fixture();
  const input = {
    id: "source:doc",
    phases: ["interpretation"],
    review: "wait",
    targets: ["board"],
  };
  const complete = () => f.invoke("knowledge_discovery_complete", input);
  const pending: Array<() => void> = [];
  await f.invoke(
    "knowledge_next_frontier",
    {},
    {
      structuredReadDelivery: {
        maxCharacters: 40_000,
        stage: (_data, commit) => pending.push(commit),
      },
    },
  );
  expect(await complete()).toMatchObject({ code: "revision_conflict" });
  for (const commit of pending) commit();
  expect(await complete()).toMatchObject({ code: "source_read_required" });
  await f.invoke("knowledge_reference");
  expect(await complete()).toMatchObject({ kind: "structured" });
  expect(f.settled).toHaveBeenCalledWith({ ...input, inputFingerprint: "fp" }, expect.anything());
  expect(input).not.toHaveProperty("inputFingerprint");
  for (const inputFingerprint of ["", "mistyped", null, 42]) {
    expect(
      await f.invoke("knowledge_discovery_complete", { ...input, inputFingerprint }),
    ).toMatchObject({ code: "revision_conflict" });
  }
  expect(
    await f.invoke("knowledge_discovery_complete", { id: input.id, review: "use" }),
  ).toMatchObject({ code: "source_use_required" });
  expect(f.settled).toHaveBeenCalledTimes(1);
  db.exec("UPDATE documents SET content_hash='v2'");
  expect(await complete()).toMatchObject({ code: "source_read_required" });
});
it("requires an explicit stamp after differing offers, even when the first comes back", async () => {
  let stamp = "first";
  const f = fixture({ truncated: false, stamp: () => stamp });
  const complete = () => f.invoke("knowledge_discovery_complete", { id: "source:doc" });
  for (const [index, value] of ["first", "first", "second", "second", "first"].entries()) {
    stamp = value;
    expect(await f.invoke("knowledge_next_frontier")).toMatchObject({
      data: { items: [{ sourceRead: { omitFingerprint: index < 2 } }] },
    });
    await complete();
  }
  expect(f.settled).toHaveBeenCalledTimes(2);
  expect(await complete()).toMatchObject({ code: "revision_conflict" });
  expect(
    await f.invoke("knowledge_discovery_complete", { id: "source:doc", inputFingerprint: "first" }),
  ).toMatchObject({ kind: "structured" });
});
it("requires a fresh offer across an erasure even with another complete same-version read", async () => {
  db.exec(
    "CREATE TABLE IF NOT EXISTS knowledge_decision_privacy(id INTEGER PRIMARY KEY,generation INTEGER NOT NULL); INSERT OR IGNORE INTO knowledge_decision_privacy VALUES(1,0)",
  );
  const f = fixture({ truncated: false });
  await f.invoke("knowledge_next_frontier");
  db.exec("UPDATE knowledge_decision_privacy SET generation=generation+1");
  await f.invoke("knowledge_reference");
  expect(await f.invoke("knowledge_discovery_complete", { id: "source:doc" })).toMatchObject({
    code: "revision_conflict",
  });
  expect(f.settled).not.toHaveBeenCalled();
});
it("allows omission for unchanged inputs only after renewed delivery and discards prior actions", async () => {
  db.exec(
    "CREATE TABLE IF NOT EXISTS knowledge_decision_privacy(id INTEGER PRIMARY KEY,generation INTEGER NOT NULL); INSERT OR IGNORE INTO knowledge_decision_privacy VALUES(1,0)",
  );
  const { invoke, settled } = fixture({
    truncated: false,
    proposal: { kind: "structured", resultType: "knowledge_propose_page", data: {} },
  });
  settled.mockResolvedValue(terminal);
  await invoke("knowledge_next_frontier");
  await invoke("knowledge_propose_page");
  db.exec("UPDATE knowledge_decision_privacy SET generation=generation+1");
  const commits: Array<() => void> = [];
  const renewed = await invoke(
    "knowledge_next_frontier",
    {},
    {
      structuredReadDelivery: {
        maxCharacters: 45_000,
        stage: (_data, commit) => commits.push(commit),
      },
    },
  );
  expect(renewed).toMatchObject({
    data: { items: [{ sourceRead: { status: "complete", omitFingerprint: true } }] },
  });
  const input = { id: completion.id, review: "unchanged" };
  const complete = (extra = {}) => invoke("knowledge_discovery_complete", { ...input, ...extra });
  expect(await complete()).toMatchObject({ code: "revision_conflict" });
  for (const commit of commits) commit();
  expect(await complete({ review: "use" })).toMatchObject({ code: "source_use_required" });
  expect(await complete({ inputFingerprint: "mistyped" })).toMatchObject({
    code: "revision_conflict",
  });
  expect(await complete()).toMatchObject({ data: { settled: true, recordedAction: false } });
  expect(settled).toHaveBeenCalledOnce();
  expect(settled).toHaveBeenCalledWith({ ...input, inputFingerprint: "fp" }, expect.anything());
});
it("still needs a complete current read when a renewed unchanged offer is truncated", async () => {
  db.exec(
    "CREATE TABLE IF NOT EXISTS knowledge_decision_privacy(id INTEGER PRIMARY KEY,generation INTEGER NOT NULL); INSERT OR IGNORE INTO knowledge_decision_privacy VALUES(1,0)",
  );
  const f = fixture();
  await f.invoke("knowledge_next_frontier");
  await f.invoke("knowledge_reference");
  db.exec("UPDATE knowledge_decision_privacy SET generation=generation+1");
  expect(await f.invoke("knowledge_next_frontier")).toMatchObject({
    data: { items: [{ sourceRead: { status: "required", omitFingerprint: true } }] },
  });
  const complete = () => f.invoke("knowledge_discovery_complete", { id: completion.id });
  expect(await complete()).toMatchObject({ code: "source_read_required" });
  await f.invoke("knowledge_reference");
  expect(await complete()).toMatchObject({ kind: "structured" });
  expect(f.settled).toHaveBeenCalledOnce();
});
it("bounds repeated identical stamp mistakes even when the same offer is refreshed", async () => {
  const f = fixture({ truncated: false, stamp: () => "a".repeat(64) });
  for (let attempt = 1; attempt <= 4; attempt++) {
    await f.invoke("knowledge_next_frontier");
    const result = await f.invoke("knowledge_discovery_complete", {
      id: completion.id,
      inputFingerprint: "b".repeat(66),
    });
    expect(result).toMatchObject({
      code: attempt === 4 ? "tool_iteration_cap" : "revision_conflict",
    });
  }
  expect(f.settled).not.toHaveBeenCalled();
});
it("does not accumulate stamp mistakes across changes of value, offer or privacy generation", async () => {
  db.exec(
    "CREATE TABLE IF NOT EXISTS knowledge_decision_privacy(id INTEGER PRIMARY KEY,generation INTEGER NOT NULL); INSERT OR IGNORE INTO knowledge_decision_privacy VALUES(1,0)",
  );
  let stamp = "first";
  const f = fixture({ truncated: false, stamp: () => stamp });
  const refuse = async (inputFingerprint: string) => {
    await f.invoke("knowledge_next_frontier");
    for (let attempt = 0; attempt < 3; attempt++)
      expect(
        await f.invoke("knowledge_discovery_complete", { id: completion.id, inputFingerprint }),
      ).toMatchObject({ code: "revision_conflict" });
  };
  await refuse("wrong");
  await refuse("different");
  stamp = "second";
  await refuse("different");
  db.exec("UPDATE knowledge_decision_privacy SET generation=generation+1");
  await refuse("different");
  expect(await f.invoke("knowledge_discovery_complete", { id: completion.id })).toMatchObject({
    code: "revision_conflict",
  });
  expect(
    await f.invoke("knowledge_discovery_complete", { id: completion.id, inputFingerprint: stamp }),
  ).toMatchObject({ kind: "structured" });
  expect(f.settled).toHaveBeenCalledOnce();
});
it("requires its own offered snapshot and does not inherit predecessor read receipts", async () => {
  const predecessor = fixture({ truncated: false });
  await predecessor.invoke("knowledge_next_frontier");
  const successor = fixture();
  expect(await successor.invoke("knowledge_discovery_complete", completion)).toMatchObject({
    code: "revision_conflict",
  });
  await successor.invoke("knowledge_next_frontier");
  expect(await successor.invoke("knowledge_discovery_complete", completion)).toMatchObject({
    code: "source_read_required",
  });
});

it.each([
  { id: "source:other", inputFingerprint: "fp" },
  { id: "source:doc", inputFingerprint: "old-fingerprint" },
])(
  "rejects unoffered completion $id/$inputFingerprint before suggesting a source read",
  async (input) => {
    const f = fixture();
    await f.invoke("knowledge_next_frontier");
    // Even a valid full read cannot grant authority to a different ID/fingerprint.
    await f.invoke("fetch_many", { documents: [{ documentId: "doc" }] });
    const result = await f.invoke("knowledge_discovery_complete", input);
    expect(result).toMatchObject({
      kind: "error",
      code: "revision_conflict",
      message: expect.stringContaining(
        input.id === "source:doc"
          ? "omit inputFingerprint"
          : "copy its exact offered id and inputFingerprint",
      ),
    });
    expect(result).not.toMatchObject({ code: "source_read_required" });
    expect(f.settled).not.toHaveBeenCalled();
    expect(await f.invoke("knowledge_discovery_complete", completion)).toMatchObject({
      kind: "structured",
    });
    expect(f.settled).toHaveBeenCalledOnce();
  },
);

it("refuses a completed body read after its metadata generation changes", async () => {
  const f = fixture({ truncated: false });
  await f.invoke("knowledge_next_frontier");
  db.prepare(
    "INSERT INTO knowledge_source_revisions(document_id,content_hash,deleted,updated_at,generation) VALUES('doc','v1',0,1,1)",
  ).run();
  expect(await f.invoke("knowledge_discovery_complete", completion)).toMatchObject({
    code: "source_read_required",
  });
  expect(f.settled).not.toHaveBeenCalled();
});

it.each([true, false])(
  "batch source read records only complete successful returned views: %s",
  async (returned) => {
    const f = fixture({
      referenceResult: {
        kind: "structured",
        resultType: "knowledge_reference",
        data: {
          items: returned
            ? [{ ok: true, value: { ref: "source:doc", revision: "v1", text: body } }]
            : [{ ok: false, ref: "source:doc", code: "reference_too_large" }],
          deferredRefs: returned ? [] : ["source:doc"],
        },
      },
    });
    await f.invoke("knowledge_next_frontier");
    await f.invoke("knowledge_reference", { refs: ["source:doc"] });
    expect(await f.invoke("knowledge_discovery_complete", completion)).toMatchObject(
      returned ? { kind: "structured" } : { kind: "error", code: "source_read_required" },
    );
    expect(f.settled).toHaveBeenCalledTimes(returned ? 1 : 0);
  },
);

it("credits only delivered whole sources in a batch with a numeric wiki revision", async () => {
  const { service } = pageFixture();
  await service.save({
    id: "workshop",
    kind: "wiki",
    title: "Workshop requirements",
    expectedRevision: 0,
    markdown: '<claim id="hours" refs="source:other">Registration opens at noon.</claim>',
    inputVersions: { "source:other": "v2" },
  });
  const f = fixture({ extraTools: buildKnowledgeTools(service, { runId: "run" }) });
  await f.invoke("knowledge_next_frontier");
  const staged: Array<{ data: object; commit: () => void }> = [];
  const result = await f.invoke(
    "knowledge_reference",
    { ref: ["wiki:workshop#claim:hours", "source:doc", "source:other#evidence:missing"] },
    {
      structuredReadDelivery: {
        maxCharacters: 12_000,
        stage: (data, commit) => staged.push({ data, commit }),
      },
    },
  );
  if (result.kind !== "structured") throw new Error("Expected a reference batch");
  expect(result.data).toMatchObject({
    items: [
      { ok: true, value: { revision: expect.any(Number) } },
      { ok: true, value: { ref: "source:doc", revision: "v1", text: body } },
      { ok: false, ref: "source:other#evidence:missing" },
    ],
  });
  const complete = () => f.invoke("knowledge_discovery_complete", completion);
  expect(await complete()).toMatchObject({ code: "source_read_required" });
  for (const { data, commit } of staged) {
    expect(data).toBe(result.data);
    commit();
  }
  expect(f.routeRevision("other")).toBeUndefined();
  expect(await complete()).toMatchObject({ kind: "structured" });
  expect(f.settled).toHaveBeenCalledOnce();
});

it.each(["delivered", "overlap", "revision", "no usage", "erased", "erased after last"] as const)(
  "paginates a large original across real Codex delivery boundaries (%s)",
  async (variant) => {
    const { service } = pageFixture();
    const text = 'Catalog "🪐" and telescope mount.\n'.repeat(900);
    db.exec(
      "CREATE TABLE IF NOT EXISTS knowledge_decision_privacy(id INTEGER PRIMARY KEY,generation INTEGER NOT NULL); INSERT OR IGNORE INTO knowledge_decision_privacy VALUES(1,0)",
    );
    const erase = () => db.exec("UPDATE knowledge_decision_privacy SET generation=generation+1");
    db.prepare("UPDATE documents SET content=? WHERE id='doc'").run(text);
    const ref = "source:doc";
    const dependencyReceipts = new KnowledgeDependencyReceipts();
    const f = fixture({
      extraTools: buildKnowledgeTools(service, { runId: "run", dependencyReceipts }),
    });
    await f.invoke("knowledge_next_frontier");
    const host = new CodexReadDeliveries();
    const tool = "knowledge_reference";
    let cursor: string | undefined;
    let received = "";
    let count = 0;
    do {
      const id = String(++count);
      expect(count).toBeLessThan(10);
      const call = host.begin(id, tool);
      const result = await f.invoke(tool, { ref, cursor }, call.hooks);
      const output = call.serialize(result, undefined);
      expect(output.text.length).toBeLessThanOrEqual(12_000);
      expect(output.text).toEqual(JSON.stringify(result));
      const part = JSON.parse(output.text).data;
      expect(part).toMatchObject({
        ref,
        revision: "v1",
        contentRange: { offset: received.length, totalCharacters: text.length },
      });
      expect(part.text.isWellFormed()).toBe(true);
      received += part.text;
      cursor = part.nextCursor;
      host.acknowledge(id, {
        tool,
        status: "completed",
        success: true,
        contentItems: [{ type: "inputText", text: output.text }],
      });
      if (variant === "revision" || variant === "erased") {
        if (variant === "revision")
          db.exec("UPDATE documents SET content_hash='v3' WHERE id='doc'");
        else erase();
        expect(
          await f.invoke(tool, { ref, cursor }, host.begin("stale", tool).hooks),
        ).toMatchObject({ code: "revision_conflict" });
        host.advance(true);
        expect(dependencyReceipts.hasRead(ref)).toBe(false);
        expect(f.routeRevision("doc")).toBeUndefined();
        return;
      }
      if (variant === "overlap" && count === 2) host.advance(false);
      expect(dependencyReceipts.hasRead(ref)).toBe(false);
      expect(f.routeRevision("doc")).toBeUndefined();
    } while (cursor);
    expect(received).toBe(text);
    expect(count).toBeGreaterThanOrEqual(3);
    if (variant === "erased after last") erase();
    if (variant !== "no usage") host.advance(true);
    const expected = variant === "delivered" ? "v1" : undefined;
    expect(dependencyReceipts.readRevision(ref)).toEqual(expected);
    expect(f.routeRevision("doc")).toEqual(expected);
    expect(await f.invoke("knowledge_discovery_complete", completion)).toMatchObject(
      expected
        ? { kind: "structured" }
        : { code: variant === "erased after last" ? "revision_conflict" : "source_read_required" },
    );
  },
);

it("makes progress when the first fetch and its retry slots would otherwise be cut", async () => {
  const text = 'Plaque "☄️" and prism 🪐.\n'.repeat(960);
  db.prepare("UPDATE documents SET content=? WHERE id='doc'").run(text);
  const fetch = createFetchManyTool({
    defaultMaxContentChars: 16_384,
    port: {
      fetch: async (id) => ({
        ref: { documentId: id, sourceId: "test:catalogue", sourceType: "test" },
        document: { id, content: text },
      }),
    },
  });
  const f = fixture({ extraTools: [fetch] });
  const host = new CodexReadDeliveries();
  await f.invoke("knowledge_next_frontier");
  let received = "";
  for (let i = 0; i < 6 && received.length < text.length; i++) {
    const id = String(i);
    const call = host.begin(id, "fetch_many");
    const request = { documentId: "doc", contentOffset: received.length };
    const documents = i ? [request] : Array.from({ length: 16 }, () => request);
    const result = await f.invoke("fetch_many", { documents }, call.hooks);
    const reply = call.serialize(result, undefined);
    expect(reply.text.length).toBeLessThanOrEqual(12_000);
    const { items } = JSON.parse(reply.text);
    expect(items).toHaveLength(documents.length);
    if (!i)
      expect(
        items.slice(1).every((item: { code: string }) => item.code === "result_too_large"),
      ).toBe(true);
    const page = items[0].document;
    expect(page.content).not.toHaveLength(0);
    expect(page.content.isWellFormed()).toBe(true);
    expect(page.contentRange.offset).toBe(received.length);
    received += page.content;
    expect(page.contentRange.nextOffset).toBe(
      received.length < text.length ? received.length : undefined,
    );
    expect(f.routeRevision("doc")).toBeUndefined();
    host.acknowledge(id, {
      tool: "fetch_many",
      status: i ? "completed" : "failed",
      success: !!i,
      contentItems: [{ type: "inputText", text: reply.text }],
    });
    host.advance(true);
  }
  expect(received).toBe(text);
  expect(f.routeRevision("doc")).toBe("v1");
  expect(await f.invoke("knowledge_discovery_complete", completion)).toMatchObject({
    kind: "structured",
  });
});

function fetchedPage(offset: number, end: number, text = body): ToolResult {
  return {
    kind: "document.batch",
    items: [
      {
        kind: "document",
        ref: { documentId: "doc", sourceId: "fictional", sourceType: "fictional" },
        document: {
          id: "doc",
          content: text.slice(offset, end),
          contentRange: {
            offset,
            returnedCharacters: end - offset,
            totalCharacters: text.length,
            truncated: true,
          },
        },
      },
    ],
  };
}
it("a result returned under the wrong request cannot authorize either document", async () => {
  const whole = fetched(body);
  if (whole.kind !== "document.batch") throw new Error("Expected a document");
  const f = fixture({
    fetch: async () => ({
      kind: "document.batch",
      items: [{ kind: "error", code: "missing", message: "First result missing" }, ...whole.items],
    }),
  });
  await f.invoke("fetch_many", { documents: [{ documentId: "doc" }, { documentId: "other" }] });
  expect(await progress(f)).toEqual({ status: "required", nextOffset: 0 });
});

it("counts only delivered fetch positions, even for pages of the same document", async () => {
  const first = fetchedPage(0, 12);
  const second = fetchedPage(12, body.length);
  const whole = fetched(body);
  if (
    first.kind !== "document.batch" ||
    second.kind !== "document.batch" ||
    whole.kind !== "document.batch"
  )
    throw new Error("Expected document pages");
  const f = fixture({
    fetch: async () => ({
      kind: "document.batch",
      items: [...first.items, ...second.items, ...whole.items],
    }),
  });
  const staged = new Map<number, () => void>();
  await f.invoke(
    "fetch_many",
    { documents: Array(3).fill({ documentId: "doc" }) },
    {
      deliverDocumentRead: (id, commit, index) => {
        expect(id).toBe("doc");
        staged.set(index!, commit);
      },
    },
  );
  expect(await progress(f)).toEqual({ status: "required", nextOffset: 0 });
  staged.get(0)!();
  expect(await progress(f)).toEqual({ status: "partial", nextOffset: 12 });
  expect(await f.invoke("knowledge_discovery_complete", completion)).toMatchObject({
    code: "source_read_required",
    message: expect.stringContaining("contentOffset=12"),
  });
  staged.get(1)!();
  expect(await progress(f)).toEqual({ status: "complete" });
});

it.each(["before", "during"] as const)(
  "keeps the current offer if an old one arrives %s settlement",
  async (timing) => {
    let version = "v1";
    const f = fixture({ truncated: false, sourceRevision: () => version, stamp: () => version });
    const delayed: Array<() => void> = [];
    await f.invoke(
      "knowledge_next_frontier",
      {},
      {
        structuredReadDelivery: {
          maxCharacters: 45_000,
          stage: (_, commit) => delayed.push(commit),
        },
      },
    );
    expect(delayed.length).toBeGreaterThan(0);
    version = "v2";
    db.prepare("UPDATE documents SET content_hash=?").run(version);
    await f.invoke("knowledge_next_frontier");
    if (timing === "before") {
      for (const commit of delayed) commit();
      for (const args of [{ id: completion.id }, { ...completion, inputFingerprint: "v1" }])
        expect(await f.invoke("knowledge_discovery_complete", args)).toMatchObject({
          code: "revision_conflict",
        });
    }
    expect(f.settled).not.toHaveBeenCalled();
    const current = { ...completion, inputFingerprint: "v2" };
    const action = Promise.withResolvers<ToolResult>();
    f.settled.mockImplementationOnce(() => action.promise);
    const pending = f.invoke("knowledge_discovery_complete", current);
    expect(f.settled).toHaveBeenCalledOnce();
    if (timing === "during") for (const commit of delayed) commit();
    action.resolve(terminal);
    expect(await pending).toMatchObject({ data: { settled: true, recordedAction: false } });
    expect(await f.invoke("knowledge_discovery_complete", current)).toMatchObject({
      code: "revision_conflict",
    });
    expect(f.settled).toHaveBeenCalledOnce();
  },
);

it.each(["page", "whole read"] as const)(
  "a delayed %s of an earlier revision cannot replace a newer prefix or complete read",
  async (late) => {
    let revision = "v1";
    let page = late === "page" ? fetchedPage(0, 5) : fetched(body);
    const f = fixture({ sourceRevision: () => revision, fetch: async () => page });
    const delayed: Array<() => void> = [];
    const args = { documents: [{ documentId: "doc" }] };
    for (let i = 0; i < 2; i++)
      await f.invoke("fetch_many", args, {
        deliverDocumentRead: (_, commit) => delayed.push(commit),
      });
    expect(delayed).toHaveLength(2);
    // The content is identical but the input generation has changed.
    revision = "v2";
    db.prepare("UPDATE documents SET content_hash=?").run(revision);
    await f.invoke("knowledge_next_frontier");
    page = fetchedPage(0, 20);
    await f.invoke("fetch_many", args);
    delayed[0]!();
    expect(await f.invoke("knowledge_discovery_complete", completion)).toMatchObject({
      code: "source_read_required",
      message: expect.stringContaining("contentOffset=20"),
    });
    page = fetchedPage(20, body.length);
    await f.invoke("fetch_many", args);
    expect(f.routeRevision("doc")).toBe("v2");
    delayed[1]!();
    expect(f.routeRevision("doc")).toBe("v2");
    expect(await f.invoke("knowledge_discovery_complete", completion)).toMatchObject({
      kind: "structured",
    });
    expect(f.settled).toHaveBeenCalledOnce();
  },
);

it("does not resurrect a staged whole read after a privacy reset", async () => {
  db.exec(
    "CREATE TABLE IF NOT EXISTS knowledge_decision_privacy(id INTEGER PRIMARY KEY,generation INTEGER NOT NULL); INSERT OR IGNORE INTO knowledge_decision_privacy VALUES(1,0)",
  );
  const f = fixture();
  const staged: Array<() => void> = [];
  await f.invoke(
    "fetch_many",
    { documents: [{ documentId: "doc" }] },
    {
      deliverDocumentRead: (_, commit) => staged.push(commit),
    },
  );
  expect(staged).toHaveLength(1);
  db.exec("UPDATE knowledge_decision_privacy SET generation=generation+1");
  expect(await progress(f)).toEqual({ status: "required", nextOffset: 0 });
  staged[0]!();
  expect(await progress(f)).toEqual({ status: "required", nextOffset: 0 });
});
it("qualifies a routed claim only after every page of its long original was delivered in this attempt", async () => {
  const text = "Workshop arrangements. ".repeat(3200);
  db.prepare("UPDATE documents SET content=?").run(text);
  let page = fetchedPage(0, 32_000, text);
  const f = fixture({ fetch: () => Promise.resolve(page) });
  const routes = new FrontierEditingReceipts(() => decisionPayloadErasureGeneration(db));
  const note = { claimId: "lighting", sourceId: "doc", reason: "different_scope" } as const;
  const offer = {
    id: "workshop",
    inputFingerprint: "workshop-fp",
    pendingClaimIds: ["lighting"],
    inputVersions: { "source:doc": "v1" },
    depth: 1,
    reconciliation: [{ ...note, reason: "open_question" }],
  };
  routes.offered([offer]);
  const explain = (read = f.routeRevision) =>
    routes.routeReads(offer.id, offer.inputFingerprint, [note], read);
  const args = { documents: [{ documentId: "doc" }] };
  await f.invoke("fetch_many", args);
  page = fetchedPage(64_000, text.length, text);
  await f.invoke("fetch_many", args);
  page = fetchedPage(32_000, 64_000, text);
  const staged: Array<() => void> = [];
  await f.invoke("fetch_many", args, {
    deliverDocumentRead: (_, commit) => staged.push(commit),
  });
  expect(() => explain()).toThrow("fetch_many");
  staged[0]!();
  expect(explain()).toEqual([{ ...note, sourceRevision: "v1" }]);
  expect(() => explain(fixture().routeRevision)).toThrow("fetch_many");
  expect(() => explain(fixture().routeRevision)).toThrowError(
    expect.objectContaining({ code: "reconciliation_read_required" }),
  );
  const read = vi.fn(f.routeRevision);
  expect(() => routes.routeReads(offer.id, "other", [note], read)).toThrow("offered");
  expect(() =>
    routes.routeReads(offer.id, offer.inputFingerprint, [{ ...note, claimId: "other" }], read),
  ).toThrow("offered");
  routes.offered([{ ...offer, reconciliation: [] }]);
  expect(() => explain(read)).toThrowError(
    expect.objectContaining({
      code: "reconciliation_not_offered",
      message: expect.stringContaining("inputVersions"),
    }),
  );
  routes.offered([offer]);
  expect(read).not.toHaveBeenCalled();
  db.prepare("UPDATE documents SET content_hash='v2'").run();
  expect(() => explain()).toThrow("fetch_many");
  page = fetched(text);
  await f.invoke("fetch_many", args);
  expect(() => explain()).toThrow("source changed");
});

it("reserves reconciliation for explicit reads and rechecks source, revision and privacy without loading the body", async () => {
  db.exec(`
    ALTER TABLE documents ADD COLUMN source_id TEXT DEFAULT 'files:archive';
    CREATE TABLE IF NOT EXISTS knowledge_decision_privacy(id INTEGER PRIMARY KEY,generation INTEGER NOT NULL);
    INSERT OR IGNORE INTO knowledge_decision_privacy VALUES(1,0)`);
  const excluded: string[] = [];
  const f = fixture({ truncated: false, excluded });
  await f.invoke("knowledge_next_frontier");
  expect(f.routeRevision("doc")).toBeUndefined();
  await f.invoke("knowledge_reference");
  await f.invoke("knowledge_next_frontier");
  const spy = vi.spyOn(db, "prepare");
  try {
    expect(f.routeRevision("doc")).toBe("v1");
    excluded.push("files");
    expect(f.routeRevision("doc")).toBeUndefined();
    excluded.pop();
    db.exec("UPDATE knowledge_decision_privacy SET generation=generation+1");
    expect(f.routeRevision("doc")).toBeUndefined();
    expect(spy.mock.calls.some(([sql]) => sql.includes("SELECT content,"))).toBe(false);
  } finally {
    spy.mockRestore();
  }
  await f.invoke("fetch_many", { documents: [{ documentId: "doc" }] });
  expect(f.routeRevision("doc")).toBe("v1");
  db.exec(
    "INSERT INTO knowledge_source_revisions(document_id,content_hash,deleted,updated_at,generation) VALUES('doc','v1',0,1,2)",
  );
  expect(f.routeRevision("doc")).toBeUndefined();
});

it("requires the delivered offer and rechecks reconciliation after async review before handing off an edit", async () => {
  createBriefsStorageTables(db);
  createKnowledgeWorkTables(db);
  db.exec(`
    INSERT INTO documents VALUES('base','The workshop permits a small audience.','prev');
    INSERT INTO knowledge_batches(id,run_id,creation_fingerprint,tier,status,created_at,updated_at)
      VALUES('batch','run','seed','routine','running',1,1);
    CREATE TABLE IF NOT EXISTS knowledge_decision_privacy(id INTEGER PRIMARY KEY,generation INTEGER NOT NULL);
    INSERT OR IGNORE INTO knowledge_decision_privacy VALUES(1,0)`);
  const log = createLogger("knowledge-routing-test");
  const deps = {
    db,
    log,
    clock: () => 10,
    getSettings: () => resolveBrainSettings(),
    writeGate: directKnowledgeGate(db),
  };
  const service = new KnowledgeService({ ...deps, tasksEnabled: () => true });
  const saved = await service.save({
    id: "workshop",
    title: "Workshop capacity",
    kind: "wiki",
    expectedRevision: 0,
    markdown:
      '<claim id="capacity" refs="source:base">The workshop permits a small audience.</claim>',
    inputVersions: { "source:base": "prev" },
  });
  const engine = new KnowledgeEngine({
    ...deps,
    service,
    decisions: { getDecision: () => null, log, recordSpend: async () => {} },
  });
  const version = { depth: 1, inputFingerprint: "offer", inputVersions: { "source:doc": "v1" } };
  vi.spyOn(engine, "next").mockResolvedValue({
    batchId: "batch",
    done: false,
    items: [
      {
        ...version,
        id: "workshop",
        pendingClaimIds: ["capacity"],
        reconciliation: [{ sourceId: "doc", claimId: "capacity", reason: "open_question" }],
      },
    ],
  });
  const preflight = vi.spyOn(engine, "preflightSaveNode").mockReturnValue({
    ...version,
    batchId: "batch",
    nodeId: "workshop",
    status: "offered",
    resultRevision: null,
    attempts: 1,
  });
  const handoff = vi.spyOn(engine, "saveNode").mockResolvedValue(saved);
  const dependencyReceipts = new KnowledgeDependencyReceipts();
  const guard = createKnowledgeSourceReadGuard(db);
  const tools = guard.wrap([
    ...buildKnowledgeTools(service, {
      runId: "run",
      batchId: "batch",
      engine,
      dependencyReceipts,
      routeReadRevision: guard.routeRevision,
    }),
    {
      name: "fetch_many",
      description: "fixture",
      schema: z.unknown(),
      invoke: () => Promise.resolve(fetched(body)),
    },
  ]);
  const invoke = (name: string, args: unknown = {}, ctx: ToolContext = context) =>
    tools.find((t) => t.name === name)!.invoke(args, ctx);
  const note = { claimId: "capacity", sourceId: "doc", reason: "different_scope" };
  const edit = () =>
    invoke("knowledge_edit", {
      node: { id: "workshop", edits: [] },
      reviewedClaimIds: ["capacity"],
      inputFingerprint: "offer",
      reconciliationReasons: [note],
    });
  const staged: Array<{ data: object; commit: () => void }> = [];
  const frontier = await invoke(
    "knowledge_next_frontier",
    {},
    {
      ...context,
      structuredReadDelivery: {
        maxCharacters: 45_000,
        stage: (data, commit) => staged.push({ data, commit }),
      },
    },
  );
  if (frontier.kind !== "structured") throw new Error("Expected an offer");
  const read = async () => {
    await invoke("knowledge_fetch", { id: "workshop", editing: true });
    await invoke("fetch_many", { documents: [{ documentId: "doc" }] });
    expect(dependencyReceipts.hasRead("source:doc")).toBe(false);
  };
  await read();
  expect(await edit()).toMatchObject({
    code: "revision_conflict",
    message: expect.stringMatching(
      /No matching offered revision.*knowledge_discovery_complete.*targets/,
    ),
  });
  expect(preflight).not.toHaveBeenCalled();
  for (const { data, commit } of staged) {
    expect(data).toBe(frontier.data);
    commit();
  }
  const pending = edit();
  expect(preflight).toHaveBeenCalledOnce();
  db.exec("UPDATE knowledge_decision_privacy SET generation=generation+1");
  expect(await pending).toMatchObject({
    code: "revision_conflict",
    message: expect.stringContaining("Evidence access changed"),
  });
  expect(handoff).not.toHaveBeenCalled();
  await invoke("knowledge_next_frontier");
  await read();
  expect(await edit()).toMatchObject({ kind: "structured" });
  expect(handoff.mock.calls[0]?.at(-1)).toEqual([{ ...note, sourceRevision: "v1" }]);
});

it("reports the first gap directly on refusal, even after overlapping and out-of-order pages", async () => {
  let page = fetchedPage(18, body.length);
  const f = fixture({ fetch: async () => page });
  await f.invoke("knowledge_next_frontier");
  const read = async (start: number, end: number) => {
    page = fetchedPage(start, end);
    await f.invoke("fetch_many", { documents: [{ documentId: "doc", contentOffset: start }] });
  };
  for (const [start, end, gap] of [
    [18, body.length, 0],
    [7, 12, 0],
    [0, 8, 12],
    [0, 6, 12],
    [12, 17, 17],
  ] as const) {
    await read(start, end);
    const refusal = await f.invoke("knowledge_discovery_complete", completion);
    expect(refusal).toMatchObject({
      code: "source_read_required",
      message: expect.stringContaining(`contentOffset=${gap}`),
    });
    expect(JSON.stringify(refusal)).not.toContain(body.slice(0, 12));
    expect(f.settled).not.toHaveBeenCalled();
  }
  await read(17, 18);
  expect(await f.invoke("knowledge_discovery_complete", completion)).toMatchObject({
    kind: "structured",
  });
  expect(f.settled).toHaveBeenCalledOnce();
});

it.each(["excluded", "revised", "erased", "deleted"] as const)(
  "withholds the original's read position when %s after a partial read",
  async (change) => {
    db.exec(`
      ALTER TABLE documents ADD COLUMN source_id TEXT DEFAULT 'files:archive';
      CREATE TABLE IF NOT EXISTS knowledge_decision_privacy(id INTEGER PRIMARY KEY,generation INTEGER NOT NULL);
      INSERT OR IGNORE INTO knowledge_decision_privacy VALUES(1,0)`);
    const excluded: string[] = [];
    const f = fixture({ excluded, fetch: async () => fetchedPage(0, 12) });
    await f.invoke("knowledge_next_frontier");
    await f.invoke("fetch_many", { documents: [{ documentId: "doc" }] });
    if (change === "excluded") excluded.push("files");
    if (change === "revised") db.exec("UPDATE documents SET content_hash='v2'");
    if (change === "erased")
      db.exec("UPDATE knowledge_decision_privacy SET generation=generation+1");
    if (change === "deleted") db.exec("DELETE FROM documents");
    const refusal = await f.invoke("knowledge_discovery_complete", completion);
    expect(refusal).toMatchObject({
      kind: "error",
      message: expect.stringContaining("knowledge_next_frontier"),
    });
    expect(JSON.stringify(refusal)).not.toContain("contentOffset=");
    expect(f.settled).not.toHaveBeenCalled();
  },
);

it("accepts exact adjacent pages without requiring a second whole-document read", async () => {
  let result = fetchedPage(0, 12);
  const f = fixture({ fetch: async () => result });
  await f.invoke("knowledge_next_frontier");
  await f.invoke("fetch_many", { documents: [{ documentId: "doc", maxContentChars: 12 }] });
  expect(await f.invoke("knowledge_discovery_complete", completion)).toMatchObject({
    code: "source_read_required",
  });
  result = fetchedPage(12, body.length);
  await f.invoke("fetch_many", { documents: [{ documentId: "doc", contentOffset: 12 }] });
  expect(await f.invoke("knowledge_discovery_complete", completion)).toMatchObject({
    kind: "structured",
  });
  expect(f.settled).toHaveBeenCalledOnce();
});
it("merges out-of-order overlaps without counting repeated characters as missing coverage", async () => {
  let result = fetchedPage(12, body.length);
  const f = fixture({ fetch: async () => result });
  await f.invoke("knowledge_next_frontier");
  for (let i = 0; i < 3; i++) await f.invoke("fetch_many", { documents: [{ documentId: "doc" }] });
  expect(await f.invoke("knowledge_discovery_complete", completion)).toMatchObject({
    code: "source_read_required",
  });
  result = fetchedPage(0, 15);
  await f.invoke("fetch_many", { documents: [{ documentId: "doc" }] });
  expect(await f.invoke("knowledge_discovery_complete", completion)).toMatchObject({
    kind: "structured",
  });
});
it.each([
  "gap",
  "wrong-offset",
  "wrong-total",
  "wrong-length",
  "changed",
  "privacy-between",
  "privacy-during",
])("refuses incomplete or invalid page coverage: %s", async (mode) => {
  let result = fetchedPage(0, 12);
  let during = false;
  db.exec(
    "CREATE TABLE IF NOT EXISTS knowledge_decision_privacy(id INTEGER PRIMARY KEY,generation INTEGER NOT NULL); INSERT OR IGNORE INTO knowledge_decision_privacy VALUES(1,0)",
  );
  const f = fixture({
    fetch: async () => {
      if (during) db.exec("UPDATE knowledge_decision_privacy SET generation=generation+1");
      return result;
    },
  });
  await f.invoke("knowledge_next_frontier");
  await f.invoke("fetch_many", { documents: [{ documentId: "doc" }] });
  result = fetchedPage(mode === "gap" ? 13 : 12, body.length);
  if (result.kind !== "document.batch" || result.items[0]?.kind !== "document")
    throw Error("Fixture result");
  const range = result.items[0].document.contentRange as {
    offset: number;
    totalCharacters: number;
    returnedCharacters: number;
  };
  if (mode === "wrong-offset") range.offset = 11;
  if (mode === "wrong-total") range.totalCharacters++;
  if (mode === "wrong-length") range.returnedCharacters++;
  if (mode === "changed") db.exec("UPDATE documents SET content_hash='v2'");
  if (mode === "privacy-between")
    db.exec("UPDATE knowledge_decision_privacy SET generation=generation+1");
  if (mode === "privacy-during") during = true;
  await f.invoke("fetch_many", { documents: [{ documentId: "doc" }] });
  expect(await f.invoke("knowledge_discovery_complete", completion)).toMatchObject({
    code: mode.startsWith("privacy-") ? "revision_conflict" : "source_read_required",
  });
  expect(f.settled).not.toHaveBeenCalled();
});
it("sends an explicit stamp straight back to the frontier after erasure even if the body is restored", async () => {
  db.exec(
    "CREATE TABLE IF NOT EXISTS knowledge_decision_privacy(id INTEGER PRIMARY KEY,generation INTEGER NOT NULL); INSERT OR IGNORE INTO knowledge_decision_privacy VALUES(1,0)",
  );
  const options = { truncated: false };
  const f = fixture(options);
  await f.invoke("knowledge_next_frontier");
  db.exec("UPDATE knowledge_decision_privacy SET generation=generation+1");
  options.truncated = true;
  expect(await f.invoke("knowledge_discovery_complete", completion)).toMatchObject({
    code: "revision_conflict",
    message: expect.stringContaining("knowledge_next_frontier"),
  });
  expect(await progress(f)).toEqual({ status: "required", nextOffset: 0 });
  expect(await f.invoke("knowledge_discovery_complete", completion)).toMatchObject({
    code: "source_read_required",
  });
  expect(f.settled).not.toHaveBeenCalled();
  await f.invoke("knowledge_reference");
  expect(await f.invoke("knowledge_discovery_complete", completion)).toMatchObject({
    kind: "structured",
  });
});

it("uses UTF-16 offsets rather than Unicode code-point counts", async () => {
  const unicode = "A🧭 map\r\n café; end.";
  db.prepare("UPDATE documents SET content=?").run(unicode);
  let result = fetchedPage(0, 2, unicode);
  const f = fixture({ fetch: async () => result });
  await f.invoke("knowledge_next_frontier");
  await f.invoke("fetch_many", { documents: [{ documentId: "doc" }] });
  result = fetchedPage(2, unicode.length, unicode);
  await f.invoke("fetch_many", { documents: [{ documentId: "doc" }] });
  expect(await f.invoke("knowledge_discovery_complete", completion)).toMatchObject({
    kind: "structured",
  });
});
it("does not combine identical-body pages across a semantic source generation", async () => {
  let revision = "v1";
  let result = fetchedPage(0, 12);
  const f = fixture({ sourceRevision: () => revision, fetch: async () => result });
  await f.invoke("knowledge_next_frontier");
  await f.invoke("fetch_many", { documents: [{ documentId: "doc" }] });
  db.prepare(
    "INSERT INTO knowledge_source_revisions(document_id,content_hash,deleted,updated_at,generation) VALUES('doc','v1',0,1,2)",
  ).run();
  revision = "v1:knowledge:2";
  await f.invoke("knowledge_next_frontier");
  result = fetchedPage(12, body.length);
  await f.invoke("fetch_many", { documents: [{ documentId: "doc" }] });
  expect(await f.invoke("knowledge_discovery_complete", completion)).toMatchObject({
    code: "source_read_required",
  });
  result = fetchedPage(0, 12);
  await f.invoke("fetch_many", { documents: [{ documentId: "doc" }] });
  expect(await f.invoke("knowledge_discovery_complete", completion)).toMatchObject({
    kind: "structured",
  });
});

async function progress(f: ReturnType<typeof fixture>) {
  const result = await f.invoke("knowledge_next_frontier");
  if (result.kind !== "structured") throw new Error("Missing frontier");
  return z
    .object({
      items: z.array(
        z.object({
          sourceRead: z.object({
            status: z.string(),
            nextOffset: z.number().optional(),
          }),
        }),
      ),
    })
    .parse(result.data).items[0]!.sourceRead;
}
it("checks truncated offers without materializing bodies, reserving inline proof for exact text", async () => {
  const materialize = vi.fn((): string => body);
  db.function("read_body", materialize);
  db.exec(`ALTER TABLE documents RENAME TO originals;
    CREATE VIEW documents AS SELECT id,read_body() AS content,content_hash FROM originals`);
  const f = fixture();
  expect(await progress(f)).toEqual({ status: "required", nextOffset: 0 });
  expect(await f.invoke("knowledge_discovery_complete", completion)).toMatchObject({
    code: "source_read_required",
  });
  db.exec(`INSERT INTO knowledge_source_revisions(document_id,content_hash,deleted,updated_at,generation)
    VALUES('doc','v1',0,1,2)`);
  expect(await progress(f)).toEqual({ status: "unavailable" });
  const sourceRevision = () => "v1:knowledge:2";
  expect(await progress(fixture({ sourceRevision }))).toEqual({
    status: "required",
    nextOffset: 0,
  });
  expect(materialize).not.toHaveBeenCalled();

  const whole = fixture({ truncated: false, sourceRevision });
  materialize.mockReturnValueOnce("A different body.");
  expect(await progress(whole)).toEqual({ status: "required", nextOffset: 0 });
  expect(await progress(whole)).toEqual({ status: "complete" });
  expect(materialize).toHaveBeenCalledTimes(2);
});

it("reports exact source read progress without treating deferred references as reads", async () => {
  let page = fetchedPage(0, 12);
  const f = fixture({
    fetch: async () => page,
    referenceResult: {
      kind: "structured",
      resultType: "reference",
      data: { items: [], deferredRefs: ["source:doc"] },
    },
  });
  expect(await progress(f)).toEqual({ status: "required", nextOffset: 0 });
  await f.invoke("knowledge_reference", { refs: ["source:doc"] });
  expect(await progress(f)).toEqual({ status: "required", nextOffset: 0 });
  await f.invoke("fetch_many", { documents: [{ documentId: "doc" }] });
  expect(await progress(f)).toEqual({ status: "partial", nextOffset: 12 });
  page = fetchedPage(12, body.length);
  await f.invoke("fetch_many", { documents: [{ documentId: "doc" }] });
  expect(await progress(f)).toEqual({ status: "complete" });
  db.prepare("UPDATE documents SET content_hash='v2' WHERE id='doc'").run();
  expect(await progress(f)).toEqual({ status: "unavailable" });
  db.prepare("DELETE FROM documents WHERE id='doc'").run();
  expect(await progress(f)).toEqual({ status: "unavailable" });
});
it("does not advertise whole read progress across privacy erasure", async () => {
  db.exec(
    "CREATE TABLE IF NOT EXISTS knowledge_decision_privacy(id INTEGER PRIMARY KEY,generation INTEGER NOT NULL); INSERT OR IGNORE INTO knowledge_decision_privacy VALUES(1,0)",
  );
  const f = fixture();
  await f.invoke("knowledge_reference");
  expect(await progress(f)).toEqual({ status: "complete" });
  db.exec("UPDATE knowledge_decision_privacy SET generation=generation+1");
  expect(await progress(f)).toEqual({ status: "required", nextOffset: 0 });
});

it("keeps read-progress overhead within the engine frontier reservation", () => {
  for (const status of ["required", "partial", "complete", "unavailable"])
    expect(
      JSON.stringify({
        sourceRead: { status, nextOffset: Number.MAX_SAFE_INTEGER, omitFingerprint: false },
      }).length,
    ).toBeLessThanOrEqual(SOURCE_READ_PROGRESS_CHARS);
});

it("reflection requires all current sources in this attempt, without widening maintenance", async () => {
  const f = fixture({ requireObservationReads: true });
  const args = { citations: ["doc"] };
  const denied = { kind: "error", code: "source_read_required" };
  expect(await f.invoke("observation_note", args)).toMatchObject(denied);
  await f.invoke("fetch_many", { documents: [{ documentId: "doc" }] });
  expect(await f.invoke("observation_note", { citations: ["doc", "missing"] })).toMatchObject(
    denied,
  );
  expect(await f.invoke("observation_note", args)).toMatchObject({ kind: "structured" });
  expect(
    await fixture({ requireObservationReads: true }).invoke("observation_note", args),
  ).toMatchObject(denied);
  db.prepare("UPDATE documents SET content_hash='v2'").run();
  expect(await f.invoke("observation_note", args)).toMatchObject(denied);
  expect(f.settled).toHaveBeenCalledOnce();
  expect(await fixture().invoke("observation_note", args)).toMatchObject({ kind: "structured" });
});

it("allows fetch validation to reject an oversized list without reading bodies", async () => {
  const [wrapped] = withKnowledgeSourceReadReceipts(
    db,
    [
      {
        name: "fetch_many",
        description: "fixture",
        schema: z.object({ documents: z.array(z.object({ documentId: z.string() })).max(1) }),
        async invoke() {
          return { kind: "error", code: "invalid_args", message: "too many" };
        },
      },
    ],
    { requireObservationReads: true },
  );
  const spy = vi.spyOn(db, "prepare");
  try {
    expect(
      await wrapped!.invoke(
        { documents: Array.from({ length: 17 }, () => ({ documentId: "doc" })) },
        context,
      ),
    ).toMatchObject({ code: "invalid_args" });
    expect(spy.mock.calls.filter(([sql]) => sql.includes("SELECT content,"))).toHaveLength(0);
  } finally {
    spy.mockRestore();
  }
});

it("takes at most one before and one after snapshot per distinct requested document", async () => {
  const single = fetched(body);
  if (single.kind !== "document.batch") throw Error("Invalid fixture");
  const f = fixture({
    fetch: async () => ({ ...single, items: [...single.items, ...single.items] }),
  });
  const spy = vi.spyOn(db, "prepare");
  try {
    await f.invoke("fetch_many", { documents: [{ documentId: "doc" }, { documentId: "doc" }] });
    expect(spy.mock.calls.filter(([sql]) => sql.includes("SELECT content,"))).toHaveLength(2);
  } finally {
    spy.mockRestore();
  }
});
