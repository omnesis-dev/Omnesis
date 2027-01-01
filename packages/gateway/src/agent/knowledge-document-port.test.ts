// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  fitToolResultForModel,
  createFetchDocumentTool,
  CitationReads,
  buildBuiltinTools,
  serializeToolResultForModel,
  type ToolContext,
  type ChatBackend,
  type TurnInput,
} from "@omnesis/agent";
import { createLogger, toolResultSchema } from "@omnesis/core";
import { renderConversation } from "../sources/omnesis-chat/render.js";
import { renderedCitationsToInputs } from "../sources/omnesis-chat/upsert.js";
import { upsertConversationCitations } from "../sources/omnesis-chat/citation-writer.js";
import { createFreshTestDatabase } from "../testing/fresh-database.js";
import { setLabFlag } from "../lab/store.js";
import { createCorpusAuthorization } from "../access/corpus-authorization.js";
import { isKnowledgeDocumentReadable } from "../brain/knowledge/retrieval-fence.js";
import { captureKnowledgeRootContext } from "../brain/knowledge/root-context.js";
import { readKnowledgeDocumentContext } from "../brain/knowledge/document-context.js";
import { readKnowledgeSourceRevision } from "../brain/knowledge/source-revision.js";
import { getKnowledgeNode } from "../brain/knowledge/storage-read.js";
import { saveKnowledgeNode } from "../brain/knowledge/storage.js";
import { ownerLifeOverview } from "../brain/knowledge/orientation-root.js";
import { CONTEXTUAL_VERIFIER } from "../brain/knowledge/claim-context.js";
import { recordKnowledgeDiscoveryTargets } from "../brain/knowledge/work-lifecycle.js";
import { ledgerScans, recordStatements } from "../brain/knowledge/test-utils.js";
import { KNOWLEDGE_PROVIDER_ID, KNOWLEDGE_SOURCE_ID } from "../brain/knowledge/source-meta.js";
import { buildKnowledgeDocumentInput } from "../brain/knowledge/mirror.js";
import { KnowledgeService } from "../brain/knowledge/service.js";
import { buildKnowledgeTools } from "../brain/knowledge/tools.js";
import { directKnowledgeGate } from "../brain/knowledge/writer.js";
import { resolveBrainSettings } from "../brain/config.js";
import { createGatewayLoopReadPort } from "../brain/interactive-loop-port.js";
import { createOpenLoop, updateOpenLoop } from "../brain/storage/open-loops.js";
import { advanceKnowledgeOwnerSync } from "../brain/knowledge/owner-sync.js";
import { convertKnowledgeOwner } from "../brain/knowledge/owner-adapters.js";
import { SyncStatusRegistry } from "../sync-status.js";
import { adaptInteractiveKnowledgeReads } from "./interactive-knowledge-read.js";
import { createGatewayDocumentPort, createGatewaySearchPort } from "./ports.js";
import { createAgentService, type AgentServiceDeps } from "./agent-lifecycle.js";
import { FsConversationStore } from "./conversation-store.js";
import type { AgentEvent } from "@omnesis/core";
import type Database from "better-sqlite3";

let db: Database.Database;
let directory: string;
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "knowledge-reader-"));
  db = createFreshTestDatabase(join(directory, "test.db"));
  document("evidence", "notes", "The observatory opens Saturday.");
});
afterEach(() => {
  vi.unstubAllEnvs();
  db.close();
  rmSync(directory, { recursive: true, force: true });
});
function document(id: string, source: string, text: string, metadata = {}, externalId = id) {
  db.prepare(
    `INSERT INTO documents(id,provider_id,source_id,external_id,title,content,content_hash,metadata,source_created_at,source_updated_at,ingested_at,updated_at)
    VALUES(?,?,?,?,?,?,?,?, '2026-01-01','2026-01-01','2026-01-01','2026-01-01')`,
  ).run(
    id,
    source === KNOWLEDGE_SOURCE_ID ? KNOWLEDGE_PROVIDER_ID : "test",
    source,
    externalId,
    id,
    text,
    "v1",
    JSON.stringify(metadata),
  );
}
function page(
  id: string,
  markdown = '<claim id="opening" refs="source:evidence">The observatory opens Saturday.</claim>',
  kind: "wiki" | "root" = "wiki",
) {
  const node = saveKnowledgeNode(
    db,
    {
      id,
      kind,
      title: id,
      markdown,
      expectedRevision: 0,
      inputVersions: { "source:evidence": "v1" },
    },
    10,
  ).node;
  const projection = buildKnowledgeDocumentInput(node);
  document(`projection-${id}`, projection.sourceId, projection.content, projection.metadata, id);
}
function link(child: string, parent: string) {
  db.prepare("INSERT INTO knowledge_links VALUES(?,?,'part_of')").run(child, parent);
}
const context: ToolContext = {
  sessionId: "knowledge-reader-session",
  messageId: "knowledge-reader-message",
  abortSignal: new AbortController().signal,
};

it("resolves wiki aliases through real tools and preserves separated pointers in model serialization", async () => {
  page("overview");
  page("detail");
  link("detail", "overview");
  const port = createGatewayDocumentPort(db);
  const single = createFetchDocumentTool({ port });
  expect(single.description).toContain("wiki:<pageId>");
  const result = toolResultSchema.parse(
    await single.invoke({ documentId: "wiki:overview" }, context),
  );
  const serialized = JSON.parse(serializeToolResultForModel(result));
  expect(serialized.document.id).toBe("projection-overview");
  expect(serialized.document.knowledgeContext).toMatchObject({
    revision: 1,
    validity: "current",
    provenance: {
      claims: [
        {
          id: "opening",
          excerpt: "The observatory opens Saturday.",
          truncated: false,
          verification: "unverified",
          verificationScope: null,
          modality: "observation",
          epistemicStatus: "asserted",
          supportLogic: "all",
        },
      ],
      items: [
        {
          claimId: "opening",
          ref: "source:evidence",
          documentId: "evidence",
          relation: "supports",
          title: "evidence",
          sourceCreatedAt: "2026-01-01",
          sourceUpdatedAt: "2026-01-01",
          observedVersion: "v1",
          currentVersion: "v1",
        },
      ],
      truncated: false,
    },
    navigation: {
      items: [{ direction: "incoming", relationship: "part_of", documentId: "projection-detail" }],
      truncated: false,
    },
  });
  const batch = buildBuiltinTools({
    ports: {
      document: port,
      search: { search: async () => ({ query: "", durationMs: 0, results: [] }) },
    },
  }).find((tool) => tool.name === "fetch_many")!;
  expect(batch.description).toContain("wiki:<pageId>");
  const batchResult = toolResultSchema.parse(
    await batch.invoke(
      { documents: [{ documentId: "wiki:overview" }, { documentId: "evidence" }] },
      context,
    ),
  );
  expect(serializeToolResultForModel(batchResult)).toContain('"knowledgeContext"');
  expect(await port.fetch("projection-detail")).not.toBeNull();
  expect(await port.fetch("evidence")).not.toBeNull();
  const plain = createFetchDocumentTool({ port: { fetch: async () => null } });
  expect(plain.description).not.toContain("wiki:<pageId>");
});

it("withholds wiki aliases and mirror IDs while retaining original document reads", async () => {
  page("overview");
  const port = createGatewayDocumentPort(db, undefined, { knowledgeReads: false });
  expect(port.supportsKnowledgeAliases).toBe(false);
  expect(port.knowledgePageRef?.("projection-overview")).toBeNull();
  expect(await port.fetch("wiki:overview")).toBeNull();
  expect(await port.fetch("projection-overview")).toBeNull();
  const original = await port.fetch("evidence");
  expect(original).toMatchObject({ document: { content: "The observatory opens Saturday." } });
  expect(original?.document).not.toHaveProperty("knowledgeContext");
  // Turning reads off does not delete the stored page.
  expect(await createGatewayDocumentPort(db).fetch("wiki:overview")).not.toBeNull();
});

it("snapshots each knowledge mode into production session orientation and qualified read policy", async () => {
  page("overview");
  page(
    "orientation",
    '<claim id="opening" refs="source:evidence">Root orientation sentinel.</claim>',
    "root",
  );
  db.prepare(
    "UPDATE knowledge_claims SET verification='verified',verifier=? WHERE node_id IN ('overview','orientation')",
  ).run(CONTEXTUAL_VERIFIER);
  for (const useBrainKnowledgeMode of [
    undefined,
    "check_stale_claims",
    "check_all_sources",
    "off",
  ] as const) {
    const expectedMode = useBrainKnowledgeMode ?? "check_stale_claims";
    let prompt = "";
    let read: unknown;
    let toolNames: string[] = [];
    let finish!: () => void;
    const ended = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const backend: ChatBackend = {
      name: "recording",
      model: "recording",
      async *runTurn(input: TurnInput): AsyncIterable<AgentEvent> {
        prompt = input.systemPrompt;
        toolNames = input.tools.map((tool) => tool.name);
        read = await input.tools
          .find((tool) => tool.name === "fetch_many")!
          .invoke(
            { documents: [{ documentId: "wiki:overview" }] },
            { sessionId: input.sessionId, messageId: input.messageId },
          );
        yield {
          type: "agent.message.start",
          payload: { sessionId: input.sessionId, messageId: input.messageId, role: "assistant" },
        };
        yield {
          type: "agent.message.end",
          payload: {
            sessionId: input.sessionId,
            messageId: input.messageId,
            stopReason: "end_turn",
          },
        };
      },
    };
    const deps: AgentServiceDeps = {
      db,
      useBrainKnowledgeMode,
      searchPipeline: { agentSearchV2Enabled: false } as AgentServiceDeps["searchPipeline"],
      syncStatus: new SyncStatusRegistry(),
      analyticsDb: { getCatalog: async () => [] } as unknown as AgentServiceDeps["analyticsDb"],
      writeGate: {
        recordCognitionSpend: async () => {},
      } as unknown as AgentServiceDeps["writeGate"],
      wsServer: {
        broadcast: (event: AgentEvent) => {
          if (event.type === "agent.message.end") finish();
        },
      } as unknown as AgentServiceDeps["wsServer"],
      conversationStore: new FsConversationStore(
        join(directory, useBrainKnowledgeMode ?? "default"),
      ),
      isApnsConfigured: () => false,
      getWatchAuthoring: () => null,
      watchFirings: () => [],
      watchFiringCount: () => 0,
      getOmnesisChatRuntime: () => undefined,
    };
    const service = createAgentService(deps, () => backend, { depthCap: 2, concurrencyCap: 2 });
    // A running service keeps the configuration it was constructed with.
    deps.useBrainKnowledgeMode = expectedMode === "off" ? "check_stale_claims" : "off";
    try {
      expect(service.useBrainKnowledgeMode).toBe(expectedMode);
      const { sessionId } = await service.createSession("device:test");
      service.sendMessage("device:test", sessionId, "What does overview say?");
      await ended;
      expect(prompt.includes("Root orientation sentinel")).toBe(expectedMode !== "off");
      expect(prompt.includes("wiki:overview")).toBe(expectedMode !== "off");
      if (expectedMode === "off") {
        expect(read).toMatchObject({ kind: "document.batch", items: [{ kind: "error" }] });
        expect(JSON.stringify(read)).not.toContain('"knowledgeContext"');
        expect(toolNames).not.toContain("fetch_loop");
        expect(toolNames).not.toContain("knowledge_fetch");
      } else {
        expect(read).toMatchObject({
          kind: "document.batch",
          items: [
            {
              kind: "document",
              document: {
                knowledgeContext: {
                  answerPolicy: {
                    mode:
                      expectedMode === "check_stale_claims" ? "verified_support" : "source_checks",
                  },
                  verifiedSupport: [
                    expect.objectContaining({ ref: "wiki:overview#claim:opening" }),
                  ],
                },
              },
            },
          ],
        });
      }
    } finally {
      await service.dispose();
    }
  }
});

it("refuses missing, malformed, obsolete and privacy-hidden aliases just like document IDs", async () => {
  page("overview");
  const port = createGatewayDocumentPort(db);
  for (const id of ["wiki:absent", "wiki:overview#claim:opening", "wiki:../overview"])
    expect(await port.fetch(id)).toBeNull();
  db.prepare("UPDATE knowledge_nodes SET revision=revision+1 WHERE id='overview'").run();
  expect(await port.fetch("wiki:overview")).toBeNull();
  expect(await port.fetch("projection-overview")).toBeNull();
  db.prepare("UPDATE knowledge_nodes SET revision=revision-1 WHERE id='overview'").run();
  db.prepare("UPDATE knowledge_source_revisions SET deleted=1 WHERE document_id='evidence'").run();
  expect(await port.fetch("wiki:overview")).toBeNull();
  expect(await port.fetch("projection-overview")).toBeNull();
});

it("does not expose withdrawn, stale-projection or missing navigation targets", async () => {
  page("overview");
  page("hidden");
  page("outdated");
  page("missing");
  link("hidden", "overview");
  link("outdated", "overview");
  link("missing", "overview");
  db.prepare(
    "UPDATE knowledge_nodes SET fields_json='{\"withdrawn\":true}' WHERE id='hidden'",
  ).run();
  db.prepare("UPDATE knowledge_nodes SET revision=2 WHERE id='outdated'").run();
  db.prepare("DELETE FROM documents WHERE id='projection-missing'").run();
  const result = await createGatewayDocumentPort(db).fetch("wiki:overview");
  expect(result).not.toBeNull();
  expect(JSON.stringify(result)).not.toContain("projection-hidden");
  expect(JSON.stringify(result)).not.toContain("projection-outdated");
  expect(JSON.stringify(result)).not.toContain("projection-missing");
});

it("keeps corpus authorization and read-size limits effective for aliases", async () => {
  page("overview");
  const exact = buildKnowledgeDocumentInput(getKnowledgeNode(db, "overview")!);
  db.prepare(
    "UPDATE documents SET title=?,content_hash=?,source_created_at=? WHERE id='projection-overview'",
  ).run(exact.title, exact.contentHash, exact.sourceCreatedAt);
  db.exec("UPDATE documents SET content_hash='v2' WHERE id='evidence'");
  expect(await createGatewayDocumentPort(db).fetch("wiki:overview")).not.toBeNull();
  const authorization = createCorpusAuthorization(
    {
      principalId: "reader",
      grantId: "grant",
      grantRevision: 1,
      credentialId: "credential",
      accessTokenId: "token",
    },
    [
      {
        capability: "direct",
        sourceMode: "allowlist",
        sourceIds: ["notes"],
        releaseMode: null,
        policyFamilyId: null,
        policyRevision: null,
        watches: "off",
        agentAppApprovals: { cards: true, terminal: false, show: "answer" as const },
        privacyPolicy: null,
      },
    ],
    "direct",
  )!;
  const restricted = createGatewayDocumentPort(db, undefined, undefined, authorization);
  expect(await restricted.fetch("wiki:overview")).toBeNull();
  expect(
    await restricted.fetch("wiki:overview", { knowledgeFocus: { question: "observatory" } }),
  ).toBeNull();
  expect(
    await restricted.fetch("wiki:overview", {
      knowledgeFocus: { question: "", claimId: "opening" },
    }),
  ).toBeNull();
  expect(await restricted.fetch("projection-overview")).toBeNull();
  await expect(
    createGatewayDocumentPort(db, undefined, { maxStoredDocumentBytes: 1 }).fetch("wiki:overview"),
  ).rejects.toThrow("read-size limit");
});

it("bounds inspected pointers and deduplicates claim excerpts independently from references", async () => {
  const refs = ["source:evidence"];
  for (let i = 0; i < 35; i++) {
    document(`source${i}`, "notes", "The observatory opens Saturday.");
    refs.push(`source:source${i}`);
  }
  const inputVersions = Object.fromEntries(refs.map((ref) => [ref, "v1"]));
  const node = saveKnowledgeNode(
    db,
    {
      id: "overview",
      kind: "wiki",
      title: "Overview",
      markdown: `<claim id="opening" refs="${refs.join(" ")}">The observatory opens Saturday.</claim>`,
      claims: [{ id: "opening", validFrom: 0 }],
      expectedRevision: 0,
      inputVersions,
    },
    10,
  ).node;
  const projection = buildKnowledgeDocumentInput(node);
  document(
    "projection-overview",
    projection.sourceId,
    projection.content,
    projection.metadata,
    node.id,
  );
  for (let i = 0; i < 18; i++) {
    page(`detail${i}`);
    link(`detail${i}`, "overview");
  }
  const result = await createGatewayDocumentPort(db).fetch("wiki:overview");
  const body = result?.document as {
    knowledgeContext: {
      provenance: { claims: unknown[]; items: unknown[]; truncated: boolean };
      navigation: { items: unknown[]; truncated: boolean };
    };
  };
  expect(body.knowledgeContext.provenance.claims).toHaveLength(1);
  expect(body.knowledgeContext.provenance.items).toHaveLength(32);
  expect(body.knowledgeContext.provenance.truncated).toBe(true);
  expect(body.knowledgeContext.navigation.items).toHaveLength(16);
  expect(body.knowledgeContext.navigation.truncated).toBe(true);
  // A focused view must not present a partial group of 36 as joint support.
  const { adapter, reads } = interactivePageReader();
  expect(await adapter.invoke({ id: "overview", claimId: "opening" }, context)).toMatchObject({
    code: "knowledge_read_unavailable",
  });
  expect(reads.snapshot(context)).toEqual([]);
  for (const knowledgeFocus of [{ question: "observatory" }, { question: "", asOf: 0 }]) {
    const focused = await createGatewayDocumentPort(db).fetch("wiki:overview", { knowledgeFocus });
    expect(focused?.document).toMatchObject({
      knowledgeContext: {
        answerPolicy: { mode: "source_checks" },
        chronology: { unavailable: "incomplete_coverage" },
        provenance: { items: [], claims: [], truncated: true },
      },
    });
  }
});

it("marks provenance stale when its observed source version changed even though the source remains readable", async () => {
  page("overview");
  db.prepare(
    "UPDATE documents SET content_hash='v2',content='The observatory opens Sunday.' WHERE id='evidence'",
  ).run();
  // The ordinary mirror worker reprojects the dynamically stale page status.
  db.prepare(
    "UPDATE documents SET metadata=json_set(metadata,'$.extra.knowledgeValidity','stale') WHERE id='projection-overview'",
  ).run();
  const port = createGatewayDocumentPort(db);
  const result = await port.fetch("wiki:overview");
  const linked = await port.fetch("wiki:overview", {
    knowledgeFocus: { question: "", claimId: "opening" },
  });
  expect(linked?.document).toMatchObject({
    knowledgeContext: {
      answerPolicy: { mode: "source_checks" },
      verifiedSupport: [],
      chronology: { timeline: [{ reason: "stale_support" }] },
      provenance: { items: [{ documentId: "evidence", stale: true }] },
    },
  });
  expect(result?.document).toMatchObject({
    knowledgeContext: {
      validity: "stale",
      provenance: {
        items: [
          expect.objectContaining({
            documentId: "evidence",
            stale: true,
            observedVersion: "v1",
            currentVersion: "v2:knowledge:1",
          }),
        ],
      },
    },
  });
});

function projectedLoop(id: string, docs = ["evidence"], reconcile = false) {
  createOpenLoop(
    db,
    {
      id,
      createdByRun: "test-run",
      title: "Prepare observatory visit",
      description: "The observatory opens Saturday.",
      confidence: 0.8,
      importance: 0.6,
      docs,
    },
    10,
  );
  if (reconcile) advanceKnowledgeOwnerSync(db, 10, 11, id);
  const node = convertKnowledgeOwner(db, "loop", id, 11).node;
  const projection = buildKnowledgeDocumentInput(node);
  document(`projection-${id}`, projection.sourceId, projection.content, projection.metadata, id);
}

it.each(["supports", "context"] as const)(
  "hides nested task pointers (%s), navigation and inherited answer authority after a Tasks opt-out",
  async (relation) => {
    vi.stubEnv("OMNESIS_EXPERIMENTAL", "1");
    setLabFlag(db, "tasks", true);
    projectedLoop("observatory-task", ["evidence"], true);
    const node = saveKnowledgeNode(
      db,
      {
        id: "booking",
        kind: "wiki",
        expectedRevision: 0,
        title: "Opening",
        markdown:
          '<claim id="status" refs="source:evidence loop:observatory-task#field:state">Saturday planning remained open. <claim id="detail" refs="source:evidence">The observatory opens Saturday.</claim></claim>',
        inputVersions: { "source:evidence": "v1", "loop:observatory-task#field:state": 1 },
        claims: [{ id: "status", relations: { "loop:observatory-task#field:state": relation } }],
      },
      20,
    ).node;
    db.prepare(
      "UPDATE knowledge_claims SET verification='verified',verifier=? WHERE node_id='booking'",
    ).run(CONTEXTUAL_VERIFIER);
    const projection = buildKnowledgeDocumentInput(node);
    document("booking-page", projection.sourceId, projection.content, projection.metadata, node.id);
    link("observatory-task", "booking");
    const port = createGatewayDocumentPort(db);
    const read = (question?: string) =>
      port.fetch("wiki:booking", question ? { knowledgeFocus: { question } } : {});
    const enabled = await read();
    expect(enabled?.document).toMatchObject({
      knowledgeContext: {
        answerPolicy: { mode: "verified_support" },
        verifiedSupport: [
          { ref: "wiki:booking#claim:status" },
          { ref: "wiki:booking#claim:detail" },
        ],
        navigation: { items: [{ documentId: "projection-observatory-task" }] },
      },
    });
    const linked = () =>
      port.fetch("wiki:booking", { knowledgeFocus: { question: "", claimId: "detail" } });
    expect((await linked())?.document).toMatchObject({
      knowledgeContext: {
        answerPolicy: { mode: "source_checks" },
        verifiedSupport: [],
        provenance: { claims: [{ id: "detail", parentId: "status" }, { id: "status" }] },
      },
    });
    setLabFlag(db, "tasks", false);
    expect(await linked()).toBeNull();
    for (const question of [undefined, "Saturday"]) {
      const hidden = await read(question);
      expect(JSON.stringify(hidden?.document)).not.toContain("observatory-task");
      expect(hidden?.document).toMatchObject({
        knowledgeContext: {
          answerPolicy: { mode: "source_checks" },
          verifiedSupport: [],
          navigation: { items: [] },
          provenance: {
            claims: expect.arrayContaining([
              expect.objectContaining({ id: "status", incomplete: true }),
            ]),
            ...(question ? { truncated: true } : {}),
          },
        },
      });
      expect(hidden?.readSnapshot?.version).not.toBe(enabled?.readSnapshot?.version);
    }
    setLabFlag(db, "tasks", true);
    expect((await read())?.readSnapshot).toEqual(enabled?.readSnapshot);
  },
);

it("preserves bounded joint provenance through loop tool protocol and model serialization", async () => {
  const docs = ["evidence"];
  for (let i = 0; i < 35; i++) {
    const id = `visit-source-${i}`;
    document(id, "notes", "The observatory opens Saturday.");
    docs.push(id);
  }
  projectedLoop("visit", docs);
  const tool = buildBuiltinTools({
    experimental: true,
    ports: {
      loopRead: createGatewayLoopReadPort(db),
      search: { search: async () => ({ query: "", durationMs: 0, results: [] }) },
      document: createGatewayDocumentPort(db),
    },
  }).find((candidate) => candidate.name === "fetch_loop")!;
  const result = toolResultSchema.parse(await tool.invoke({ loopId: "visit" }, context));
  const serialized = JSON.parse(serializeToolResultForModel(result));
  const provenance = serialized.loop.knowledgeContext.provenance;
  expect(provenance.items).toHaveLength(32);
  expect(provenance.claims).toHaveLength(1);
  expect(provenance.truncated).toBe(true);
  expect(provenance.items[0]).toMatchObject({
    claimId: "legacy",
    documentId: "evidence",
    title: "evidence",
    observedVersion: "v1",
    currentVersion: "v1",
    sourceCreatedAt: "2026-01-01",
  });
  expect(serialized.loop.knowledgeContext.guidance).toContain(
    "References sharing a claimId support that claim together under its supportLogic",
  );
});

it("omits loop provenance when its projection is missing or obsolete and refuses erased owners", async () => {
  projectedLoop("visit");
  const port = createGatewayLoopReadPort(db);
  expect((await port.fetch("visit"))?.knowledgeContext).toBeDefined();
  db.prepare(
    "UPDATE documents SET metadata=json_set(metadata,'$.extra.knowledgeRevision',0) WHERE id='projection-visit'",
  ).run();
  const obsolete = (await port.fetch("visit"))?.knowledgeContext;
  expect(obsolete).toMatchObject({ answerPolicy: { mode: "source_checks" }, verifiedSupport: [] });
  expect(obsolete).not.toHaveProperty("provenance");
  expect(obsolete).not.toHaveProperty("documentId");
  db.prepare("DELETE FROM documents WHERE id='projection-visit'").run();
  expect((await port.fetch("visit"))?.knowledgeContext).toEqual(obsolete);
  // A deleted source leaves the loop readable for review; erasing the owner hides it.
  db.prepare("UPDATE knowledge_source_revisions SET deleted=1 WHERE document_id='evidence'").run();
  expect(await port.fetch("visit")).not.toBeNull();
  db.prepare(
    "INSERT INTO knowledge_cascade_jobs(kind,target_kind,target_id,revision,created_at) VALUES('purge','node','visit','deleted',20)",
  ).run();
  expect(await port.fetch("visit")).toBeNull();
});

it("retains current and observed source versions in a readable stale loop projection", async () => {
  projectedLoop("visit");
  db.prepare("UPDATE documents SET content_hash='v2' WHERE id='evidence'").run();
  db.prepare(
    "UPDATE documents SET metadata=json_set(metadata,'$.extra.knowledgeValidity','stale') WHERE id='projection-visit'",
  ).run();
  expect((await createGatewayLoopReadPort(db).fetch("visit"))?.knowledgeContext).toMatchObject({
    validity: "stale",
    provenance: {
      items: [
        expect.objectContaining({
          documentId: "evidence",
          observedVersion: "v1",
          currentVersion: "v2:knowledge:1",
          stale: true,
        }),
      ],
    },
  });
});

it.each(["done", "dismissed"] as const)(
  "keeps terminal %s owners behind the same erasure fence",
  async (state) => {
    projectedLoop("visit");
    updateOpenLoop(db, "visit", { state }, 12);
    const port = createGatewayLoopReadPort(db);
    expect(await port.fetch("visit")).toMatchObject({ state });
    db.prepare(
      "INSERT INTO knowledge_cascade_jobs(kind,target_kind,target_id,revision,created_at) VALUES('purge','node','visit','deleted',20)",
    ).run();
    expect(await port.fetch("visit")).toBeNull();
  },
);

it("exposes bounded semantic claim states without promoting literal proof to contextual proof", async () => {
  page("overview");
  db.prepare(
    "UPDATE knowledge_claims SET verification='verified',verifier='entailment-verifier',modality='reported',epistemic_status='disputed',attribution=?,valid_from=10,valid_until=20 WHERE node_id='overview'",
  ).run("A".repeat(500));
  const port = createGatewayDocumentPort(db);
  const read = async () =>
    (await port.fetch("wiki:overview"))?.document as {
      knowledgeContext: { provenance: { claims: unknown[] } };
    };
  expect((await read()).knowledgeContext.provenance.claims).toEqual([
    expect.objectContaining({
      verification: "verified",
      verificationScope: "claim_text",
      modality: "reported",
      epistemicStatus: "disputed",
      supportLogic: "all",
      attribution: "A".repeat(300),
      validFrom: 10,
      validUntil: 20,
    }),
  ]);
  db.prepare(
    "UPDATE knowledge_claims SET verifier='contextual-entailment-verifier-v1' WHERE node_id='overview'",
  ).run();
  expect((await read()).knowledgeContext.provenance.claims[0]).toMatchObject({
    verificationScope: "claim_text",
  });
  db.prepare("UPDATE knowledge_claims SET verifier=? WHERE node_id='overview'").run(
    CONTEXTUAL_VERIFIER,
  );
  expect((await read()).knowledgeContext.provenance.claims[0]).toMatchObject({
    verificationScope: "page_context",
  });
});

it("retains unsupported reference-free claim states instead of silently dropping them", async () => {
  const node = saveKnowledgeNode(
    db,
    {
      id: "question",
      kind: "wiki",
      title: "Planning question",
      markdown: '<claim id="unknown" refs="">When will the observatory reopen?</claim>',
      expectedRevision: 0,
      claims: [{ id: "unknown", modality: "question", epistemicStatus: "unsupported" }],
      inputVersions: {},
    },
    10,
  ).node;
  const projection = buildKnowledgeDocumentInput(node);
  document(
    "projection-question",
    projection.sourceId,
    projection.content,
    projection.metadata,
    node.id,
  );
  const result = await createGatewayDocumentPort(db).fetch("wiki:question");
  expect(result?.document).toMatchObject({
    knowledgeContext: {
      provenance: {
        claims: [
          expect.objectContaining({
            id: "unknown",
            verification: "unverified",
            verificationScope: null,
            modality: "question",
            epistemicStatus: "unsupported",
          }),
        ],
        items: [],
      },
    },
  });
});

it("exports complete qualified current support without promoting unverified ancestors", async () => {
  page(
    "qualified",
    '# Instrument calibration\n<claim id="parent" refs="source:evidence">The observatory opens Saturday. <claim id="child" refs="source:evidence">It opens Saturday.</claim></claim>',
  );
  db.prepare(
    "UPDATE knowledge_claims SET verification='verified',verifier=? WHERE node_id='qualified'",
  ).run(CONTEXTUAL_VERIFIER);
  const port = createGatewayDocumentPort(db);
  const first = await port.fetch("wiki:qualified");
  const context = (
    first!.document as {
      knowledgeContext: { guidance: string; verifiedSupport: Array<{ ref: string; text: string }> };
    }
  ).knowledgeContext;
  expect(context.guidance).toContain("This is a summary Omnesis wrote, not a source.");
  expect(context).toMatchObject({ answerPolicy: { mode: "verified_support" } });
  expect(context.guidance).toContain("without reopening their sources merely to verify them again");
  expect(context.guidance).toContain("only those statements, not other prose or omitted claims");
  expect(context.guidance).toContain("Keep the normal citation requirements");
  expect(context.guidance).toContain(
    "provenance.items gives the documentId (with matching claimId) each rests on; read those with fetch_many",
  );
  expect(context.guidance).toContain("verifiedSupport lists statements individually checked");
  expect(context.guidance).toContain("other prose is orientation");
  expect(context.guidance).toContain("Navigation links are for finding related pages, not support");
  expect(context.guidance).toContain("check later evidence when currentness matters");
  expect(context.guidance).toContain("when a record was created or changed");
  expect(context.guidance).toContain("when it was written or maintained");
  expect(context.guidance).toContain("not that every statement still describes today");
  expect(context.guidance).not.toContain("Source dates describe source events");
  const child = context.verifiedSupport.find((item) => item.ref.endsWith("#claim:child"));
  const checkedContext = readKnowledgeDocumentContext(db, "projection-qualified", {
    allowVerifiedAnswers: false,
  });
  expect(checkedContext).toMatchObject({
    answerPolicy: { mode: "source_checks" },
    verifiedSupport: context.verifiedSupport,
  });
  expect(checkedContext!.guidance).toContain(
    "requires source checks even when verifiedSupport contains qualified statements",
  );
  expect(checkedContext!.guidance).not.toContain("no qualified statements are available");
  expect(checkedContext!.guidance).not.toContain("you may answer directly");
  const checkedRead = await createGatewayDocumentPort(db, undefined, {
    allowVerifiedAnswers: false,
  }).fetch("wiki:qualified");
  expect(checkedRead!.document).toMatchObject({
    knowledgeContext: {
      answerPolicy: { mode: "source_checks" },
      verifiedSupport: context.verifiedSupport,
    },
  });
  expect(JSON.parse(JSON.parse(child!.text).statement)).toMatchObject({
    claim: "It opens Saturday.",
    context: { pageTitle: "qualified", sectionPaths: [["Instrument calibration"]] },
  });
  expect(JSON.parse(JSON.parse(child!.text).statement).context.enclosingClaims).toHaveLength(1);
  db.prepare(
    "UPDATE knowledge_claims SET verification='unverified' WHERE node_id='qualified' AND id='parent'",
  ).run();
  const second = await port.fetch("wiki:qualified");
  expect(second!.readSnapshot?.version).not.toBe(first!.readSnapshot?.version);
  expect(
    (second!.document as { knowledgeContext: { verifiedSupport: unknown[] } }).knowledgeContext
      .verifiedSupport,
  ).toEqual([]);
  expect(second!.document).toMatchObject({
    knowledgeContext: { answerPolicy: { mode: "source_checks" } },
  });
});

it.each([
  ["wiki", "overview"],
  ["wiki", "wiki:overview"],
  ["root", "overview"],
  ["root", "wiki:overview"],
] as const)("adapts %s read %s through the real projection and privacy fence", async (kind, id) => {
  page("overview", undefined, kind);
  const documentPort = createGatewayDocumentPort(db);
  const reads = new CitationReads();
  const tools = buildBuiltinTools({
    citationReads: reads,
    ports: {
      document: documentPort,
      search: {
        search: async () => {
          throw new Error("Search is not used");
        },
      },
    },
  });
  const service = new KnowledgeService({
    db,
    writeGate: directKnowledgeGate(db),
    getSettings: () => resolveBrainSettings(),
    getEntailmentVerifier: () => Promise.resolve(null),
    clock: () => 100,
    log: createLogger("knowledge-read-test"),
  });
  const canonical = buildKnowledgeTools(service, { runId: "interactive-read-test" }).filter(
    (tool) => tool.name === "knowledge_fetch",
  );
  const [tool] = adaptInteractiveKnowledgeReads(
    canonical,
    tools,
    documentPort.supportsKnowledgeAliases === true,
  );
  const result = await tool!.invoke({ id }, context);
  expect(result).toMatchObject({
    kind: "document.batch",
    items: [{ kind: "document", ref: { documentId: "projection-overview" } }],
  });
  expect(reads.snapshot(context).map((row) => row.documentId)).toEqual(["projection-overview"]);
  if (result.kind !== "document.batch" || result.items[0]?.kind !== "document")
    throw new Error("Expected an authorized projection read");
  expect(result.items[0].document).toMatchObject({
    knowledgeContext: {
      validity: "current",
      verifiedSupport: [],
      answerPolicy: { mode: "source_checks" },
    },
  });
  const annotate = tools.find((tool) => tool.name === "annotate_many")!;
  expect(
    await annotate.invoke(
      {
        annotations: [
          { documentId: "projection-overview", quote: "The observatory opens Saturday." },
        ],
      },
      context,
    ),
  ).toMatchObject({
    kind: "annotate.batch",
    items: [{ kind: "annotate.recorded", documentId: "projection-overview" }],
  });

  expect(await tool!.invoke({ id: "evidence" }, context)).toMatchObject({
    kind: "error",
    code: "knowledge_read_unavailable",
  });
  db.prepare("UPDATE knowledge_source_revisions SET deleted=1 WHERE document_id='evidence'").run();
  const nextContext = { ...context, messageId: "after-removal" };
  expect(await tool!.invoke({ id }, nextContext)).toMatchObject({
    kind: "error",
    code: "knowledge_read_unavailable",
  });
  expect(reads.snapshot(nextContext)).toEqual([]);
});

it("binds full-page authority independently of a proof-preserving maintenance projection", async () => {
  page("stable");
  db.prepare("UPDATE documents SET title='stable' WHERE id='projection-stable'").run();
  const port = createGatewayDocumentPort(db);
  const before = await port.fetch("wiki:stable");
  const authority = before!.readSnapshot!.fullPageAuthorityVersion;
  expect(authority).toBeTypeOf("string");
  const saved = saveKnowledgeNode(
    db,
    {
      id: "stable",
      kind: "wiki",
      title: "stable",
      expectedRevision: 1,
      markdown:
        '<claim id="opening" refs="source:evidence">The observatory opens Saturday.</claim>',
      inputVersions: { "source:evidence": "v1" },
    },
    20,
  ).node;
  const projection = buildKnowledgeDocumentInput(saved);
  db.prepare(
    "UPDATE documents SET content=?,content_hash=?,metadata=?,updated_at=? WHERE id=?",
  ).run(
    projection.content,
    projection.contentHash,
    JSON.stringify(projection.metadata),
    "2026-01-02",
    "projection-stable",
  );
  const after = await port.fetch("wiki:stable");
  expect(after!.readSnapshot!.version).not.toBe(before!.readSnapshot!.version);
  expect(after!.readSnapshot!.fullPageAuthorityVersion).toBe(authority);
});

it.each(["fact", "proof", "relation", "source", "privacy", "projection"])(
  "does not preserve full-page authority after a %s change",
  async (change) => {
    page("guarded");
    db.prepare("UPDATE documents SET title='guarded' WHERE id='projection-guarded'").run();
    const port = createGatewayDocumentPort(db);
    const before = await port.fetch("wiki:guarded");
    expect(before!.readSnapshot!.fullPageAuthorityVersion).toBeTypeOf("string");
    if (change === "projection")
      db.exec(
        "UPDATE documents SET content=content || ' Unobserved assertion.' WHERE id='projection-guarded'",
      );
    if (change === "fact")
      db.exec(
        "UPDATE knowledge_nodes SET plain_text='A different observation.',meaning_revision=meaning_revision+1 WHERE id='guarded'",
      );
    if (change === "proof")
      db.exec(
        "UPDATE knowledge_claims SET verification='verified',verifier='different-policy' WHERE node_id='guarded'",
      );
    if (change === "relation")
      db.exec("UPDATE knowledge_dependencies SET relation='context' WHERE node_id='guarded'");
    if (change === "source")
      db.exec(
        "UPDATE documents SET content='Changed source',content_hash='new' WHERE id='evidence'",
      );
    if (change === "privacy") db.exec("DELETE FROM documents WHERE id='evidence'");
    const after = await port.fetch("wiki:guarded");
    expect(after?.readSnapshot?.fullPageAuthorityVersion).not.toBe(
      before!.readSnapshot!.fullPageAuthorityVersion,
    );
  },
);

it("retains only independent current claims in a readable stale page and root", async () => {
  document("changing", "notes", "The kiln inspection is planned for Monday.");
  const node = saveKnowledgeNode(
    db,
    {
      id: "partial-root",
      kind: "root",
      title: "Workshop overview",
      expectedRevision: 0,
      markdown:
        '<claim id="steady" refs="source:evidence">The observatory opens Saturday.</claim>\n<claim id="changing" refs="source:changing">The kiln inspection is planned for Monday.</claim>',
      inputVersions: { "source:evidence": "v1", "source:changing": "v1" },
    },
    10,
  ).node;
  db.prepare("UPDATE knowledge_claims SET verification='verified',verifier=? WHERE node_id=?").run(
    CONTEXTUAL_VERIFIER,
    node.id,
  );
  const mirror = buildKnowledgeDocumentInput(node);
  document("partial-mirror", mirror.sourceId, mirror.content, mirror.metadata, node.id);
  db.prepare(
    "UPDATE documents SET title=?,content_hash=?,source_created_at=? WHERE id='partial-mirror'",
  ).run(mirror.title, mirror.contentHash, mirror.sourceCreatedAt);
  const port = createGatewayDocumentPort(db);
  const before = await port.fetch("wiki:partial-root");
  db.prepare(
    "UPDATE documents SET content_hash='v2',content='The kiln inspection was cancelled.' WHERE id='changing'",
  ).run();
  // Search/index exposure stays strict while the direct read uses an exact,
  // source-owned effective projection at the same physical revision.
  expect(isKnowledgeDocumentReadable(db, "partial-mirror")).toBe(false);
  const lagged = await port.fetch("wiki:partial-root");
  expect((lagged!.document as { content: string }).content).toContain("revision 1; stale.");
  expect(lagged!.readSnapshot!.fullPageAuthorityVersion).toBeUndefined();
  const checkedLagged = await createGatewayDocumentPort(db, undefined, {
    allowVerifiedAnswers: false,
  }).fetch("wiki:partial-root");
  expect(checkedLagged?.document).toMatchObject({
    knowledgeContext: {
      answerPolicy: { mode: "source_checks" },
      verifiedSupport: [expect.objectContaining({ ref: "wiki:partial-root#claim:steady" })],
      supportCoverage: { partial: true },
    },
  });
  expect(await port.fetch("partial-mirror")).toEqual(lagged);
  const reads = new CitationReads();
  expect(reads.record(context, lagged!, true)).toBe(true);
  const publish = await pendingPageCitation(reads, "partial-mirror", true);
  expect(publish()).toMatchObject({ items: [{ kind: "annotate.recorded" }] });
  const revoked = await pendingPageCitation(reads, "partial-mirror", true);
  const initial = await pendingPageCitation(reads, "partial-mirror");
  const searchOnly = new CitationReads();
  const preview = await pendingPageCitation(searchOnly, "partial-mirror");
  expect(searchOnly.snapshot(context)).toEqual([]);
  db.exec("UPDATE knowledge_claims SET verification='unverified' WHERE id='steady'");
  for (const publishAfterChange of [revoked, initial, preview])
    expect(publishAfterChange()).toMatchObject({ items: [{ code: "citation_read_required" }] });
  db.exec("UPDATE knowledge_claims SET verification='verified' WHERE id='steady'");
  const stale = buildKnowledgeDocumentInput(getKnowledgeNode(db, node.id)!);
  db.prepare(
    "UPDATE documents SET title=?,content=?,content_hash=?,metadata=? WHERE id='partial-mirror'",
  ).run(stale.title, stale.content, stale.contentHash, JSON.stringify(stale.metadata));
  const after = await port.fetch("wiki:partial-root");
  const overlay = (
    after!.document as {
      knowledgeContext: {
        validity: string;
        verifiedSupport: Array<{ ref: string }>;
        supportCoverage: { partial: boolean };
      };
    }
  ).knowledgeContext;
  expect(overlay.validity).toBe("stale");
  expect(overlay).toMatchObject({ answerPolicy: { mode: "verified_support" } });
  expect(overlay.verifiedSupport.map((x) => x.ref)).toEqual(["wiki:partial-root#claim:steady"]);
  expect(overlay.supportCoverage.partial).toBe(true);
  expect(
    readKnowledgeDocumentContext(db, "partial-mirror", { allowVerifiedAnswers: false }),
  ).toMatchObject({
    answerPolicy: { mode: "source_checks" },
    verifiedSupport: overlay.verifiedSupport,
    supportCoverage: { partial: true },
  });
  expect(after!.readSnapshot!.version).not.toBe(before!.readSnapshot!.version);
  expect(after!.readSnapshot!.fullPageAuthorityVersion).toBeUndefined();
  const captured = captureKnowledgeRootContext(db);
  expect(captured.support).toHaveLength(1);
  expect(captured.support[0]!.text).toContain("observatory");
  // Deleting the sibling's source is a change like an edit: the page stays
  // readable and the independent claim keeps its support.
  db.prepare("DELETE FROM documents WHERE id='changing'").run();
  expect(await port.fetch("wiki:partial-root")).not.toBeNull();
  expect(captureKnowledgeRootContext(db).support.map((item) => item.text)).toEqual([
    expect.stringContaining("observatory"),
  ]);
});

it("bounds partial qualified support and never upgrades an obsolete contextual policy", async () => {
  page(
    "bounded",
    Array.from(
      { length: 17 },
      (_, i) => `<claim id="c${i}" refs="source:evidence">The observatory opens Saturday.</claim>`,
    ).join("\n"),
  );
  db.prepare(
    "UPDATE knowledge_claims SET verification='verified',verifier=? WHERE node_id='bounded'",
  ).run(CONTEXTUAL_VERIFIER);
  const port = createGatewayDocumentPort(db);
  const first = await port.fetch("wiki:bounded");
  const data = (
    first!.document as {
      knowledgeContext: { verifiedSupport: unknown[]; supportCoverage: { truncated: boolean } };
    }
  ).knowledgeContext;
  expect(data.verifiedSupport).toHaveLength(16);
  expect(data).toMatchObject({ answerPolicy: { mode: "verified_support" } });
  expect(data.supportCoverage.truncated).toBe(true);
  db.prepare(
    "UPDATE knowledge_claims SET verifier='contextual-entailment-verifier-v1' WHERE node_id='bounded'",
  ).run();
  const next = await port.fetch("wiki:bounded");
  expect(
    (next!.document as { knowledgeContext: { verifiedSupport: unknown[] } }).knowledgeContext
      .verifiedSupport,
  ).toEqual([]);
  expect(next!.document).toMatchObject({
    knowledgeContext: { answerPolicy: { mode: "source_checks" } },
  });
  expect(next!.readSnapshot!.version).not.toBe(first!.readSnapshot!.version);
});

it.each(["body", "title", "hash", "metadata", "created", "revision", "withdrawn"])(
  "refuses %s corruption or unavailability rather than repairing a mirror",
  async (change) => {
    page("fenced");
    const node = getKnowledgeNode(db, "fenced")!;
    const projection = buildKnowledgeDocumentInput(node);
    db.prepare(
      "UPDATE documents SET title=?,content_hash=?,source_created_at=? WHERE id='projection-fenced'",
    ).run(projection.title, projection.contentHash, projection.sourceCreatedAt);
    db.exec("UPDATE documents SET content_hash='v2' WHERE id='evidence'");
    if (change === "body")
      db.exec("UPDATE documents SET content='Corrupt prose' WHERE id='projection-fenced'");
    if (change === "title")
      db.exec("UPDATE documents SET title='Wrong title' WHERE id='projection-fenced'");
    if (change === "hash")
      db.exec("UPDATE documents SET content_hash='wrong' WHERE id='projection-fenced'");
    if (change === "metadata")
      db.exec(
        "UPDATE documents SET metadata=json_set(metadata,'$.extra.unexpected',1) WHERE id='projection-fenced'",
      );
    if (change === "created")
      db.exec("UPDATE documents SET source_created_at='2030-01-01' WHERE id='projection-fenced'");
    if (change === "revision")
      db.exec(
        "UPDATE documents SET metadata=json_set(metadata,'$.extra.knowledgeRevision',2) WHERE id='projection-fenced'",
      );
    if (change === "withdrawn")
      db.exec(
        "UPDATE knowledge_nodes SET fields_json=json_set(fields_json,'$.withdrawn',1) WHERE id='fenced'",
      );
    expect(await createGatewayDocumentPort(db).fetch("projection-fenced")).toBeNull();
    expect(await createGatewayDocumentPort(db).fetch("wiki:fenced")).toBeNull();
  },
);

it("uses exact emitted offsets without upgrading earlier reads across freshness transitions", async () => {
  page("offsets");
  const initial = buildKnowledgeDocumentInput(getKnowledgeNode(db, "offsets")!);
  db.prepare(
    "UPDATE documents SET title=?,content_hash=?,source_created_at=? WHERE id='projection-offsets'",
  ).run(initial.title, initial.contentHash, initial.sourceCreatedAt);
  const port = createGatewayDocumentPort(db);
  const reads = new CitationReads();
  const before = (await port.fetch("wiki:offsets"))!;
  reads.record(context, before, true);
  db.exec("UPDATE knowledge_nodes SET validity='stale' WHERE id='offsets'");
  const stale = (await port.fetch("wiki:offsets"))!;
  expect(reads.resolve(context, stale)).toBeNull();
  const body = (stale.document as { content: string }).content;
  const quote = "The observatory opens Saturday.";
  const offset = body.indexOf(quote);
  const tool = createFetchDocumentTool({ port, citationReads: reads });
  const part = await tool.invoke(
    { documentId: "wiki:offsets", contentOffset: offset, maxContentChars: quote.length },
    context,
  );
  expect(JSON.stringify(part)).toContain(quote);
  expect(reads.resolve(context, stale, quote)).toEqual({ quote });
  expect(reads.resolve(context, stale)).toBeNull();
  expect(reads.snapshot(context)[0]!.fullPageAuthorityVersion).toBeUndefined();
  // A stored stale mirror may subsequently be current at the same revision.
  const staleProjection = buildKnowledgeDocumentInput(getKnowledgeNode(db, "offsets")!);
  db.prepare(
    "UPDATE documents SET content=?,content_hash=?,metadata=? WHERE id='projection-offsets'",
  ).run(
    staleProjection.content,
    staleProjection.contentHash,
    JSON.stringify(staleProjection.metadata),
  );
  db.exec("UPDATE knowledge_nodes SET validity='current' WHERE id='offsets'");
  const storedBytes = (
    db
      .prepare(
        "SELECT length(CAST(content AS BLOB))+length(CAST(metadata AS BLOB))+length(CAST(title AS BLOB)) size FROM documents WHERE id='projection-offsets'",
      )
      .get() as { size: number }
  ).size;
  await expect(
    createGatewayDocumentPort(db, undefined, { maxStoredDocumentBytes: storedBytes }).fetch(
      "wiki:offsets",
    ),
  ).rejects.toThrow("read-size limit");
  const restored = (await port.fetch("projection-offsets"))!;
  expect(restored.readSnapshot!.fullPageAuthorityVersion).toBeDefined();
  expect(reads.resolve(context, restored, quote)).toBeNull();
  reads.record(context, restored, false, { offset: 0, length: 5 });
  expect(reads.snapshot(context)[0]!.fullPageAuthorityVersion).toBeUndefined();
  reads.record(context, restored, true);
  expect(reads.resolve(context, restored)).toEqual({});
});

it("persists an authorized alias citation as a canonical conversation edge", async () => {
  page("observatory-guide");
  document("conversation", "omnesis-chat", "Observatory discussion");
  // A background-run port: a citation needs a read of the cited page first.
  const port = createGatewayDocumentPort(db, undefined, { requireCitationRead: true });
  const tools = buildBuiltinTools({
    ports: {
      document: port,
      search: {
        search: async () => {
          throw new Error("Search is not used");
        },
      },
    },
  });
  const fetch = tools.find((t) => t.name === "fetch_many")!;
  const annotate = tools.find((t) => t.name === "annotate_many")!;
  const args = { annotations: [{ documentId: "wiki:observatory-guide" }] };
  expect(await annotate.invoke(args, context)).toMatchObject({
    kind: "annotate.batch",
    items: [{ kind: "error", code: "citation_read_required" }],
  });
  await fetch.invoke({ documents: [{ documentId: "wiki:observatory-guide" }] }, context);
  const result = await annotate.invoke(args, context);
  expect(result).toMatchObject({
    kind: "annotate.batch",
    items: [
      {
        kind: "annotate.recorded",
        documentId: "projection-observatory-guide",
        ref: { documentId: "projection-observatory-guide" },
      },
    ],
  });
  const rendered = renderConversation({
    id: "session",
    callerId: "test",
    model: "scripted",
    backend: "replay",
    createdAt: "2027-02-01T00:00:00Z",
    updatedAt: "2027-02-01T00:00:00Z",
    title: "Observatory",
    pinned: false,
    messages: [{ role: "user", parts: [{ kind: "tool_result", toolCallId: "citation", result }] }],
  });
  expect(
    upsertConversationCitations(db, "conversation", renderedCitationsToInputs(rendered.citations)),
  ).toEqual({ removed: 0, inserted: 1 });
  expect(
    db.prepare("SELECT target_doc_id FROM document_links WHERE source_doc_id='conversation'").all(),
  ).toEqual([{ target_doc_id: "projection-observatory-guide" }]);
  db.prepare("UPDATE knowledge_source_revisions SET deleted=1 WHERE document_id='evidence'").run();
  expect(await annotate.invoke(args, context)).toMatchObject({
    kind: "annotate.batch",
    items: [{ kind: "error", code: "document_not_found" }],
  });
});

it("exposes qualified loop assertions through the real fetch tool without promoting tracking state", async () => {
  vi.stubEnv("OMNESIS_EXPERIMENTAL", "1");
  setLabFlag(db, "tasks", true);
  projectedLoop("qualified-loop", ["evidence"], true);
  db.prepare(
    "UPDATE knowledge_dependencies SET relation='supports' WHERE node_id='qualified-loop'",
  ).run();
  db.prepare(
    "UPDATE knowledge_claims SET verification='verified',verifier=?,modality='observation',attribution='Observatory notice',valid_from=10,valid_until=20 WHERE node_id=?",
  ).run(CONTEXTUAL_VERIFIER, "qualified-loop");
  const reads = new CitationReads();
  const tools = buildBuiltinTools({
    citationReads: reads,
    experimental: true,
    ports: {
      loopRead: createGatewayLoopReadPort(db, () => 15),
      search: { search: async () => ({ query: "", durationMs: 0, results: [] }) },
      document: createGatewayDocumentPort(db),
    },
  });
  const tool = tools.find((entry) => entry.name === "fetch_loop")!;
  const result = toolResultSchema.parse(await tool.invoke({ loopId: "qualified-loop" }, context));
  const serialized = JSON.parse(serializeToolResultForModel(result));
  const support = serialized.loop.knowledgeContext.verifiedSupport;
  expect(serialized.loop.knowledgeContext).toMatchObject({
    answerPolicy: { mode: "verified_support" },
    documentId: "projection-qualified-loop",
  });
  expect(support).toHaveLength(1);
  expect(support[0].ref).toBe("loop:qualified-loop#claim:legacy");
  expect(JSON.parse(support[0].text)).toEqual({
    statement: "The observatory opens Saturday.",
    semantics: {
      epistemicStatus: "asserted",
      modality: "observation",
      attribution: "Observatory notice",
      validFrom: 10,
      validUntil: 20,
    },
  });
  expect(JSON.parse(support[0].interpretationContext)).toMatchObject({
    pageTitle: "Prepare observatory visit",
    outcome: { text: "The observatory opens Saturday." },
  });
  expect(support[0].text).not.toContain('"state":"open"');
  expect(support[0].text).not.toContain("Prepare observatory visit");
  expect(serialized.loop.state).toBe("open");
  const checkedLoop = await createGatewayLoopReadPort(db, () => 15, {
    allowVerifiedAnswers: false,
  }).fetch("qualified-loop");
  expect(checkedLoop?.knowledgeContext).toMatchObject({
    answerPolicy: { mode: "source_checks" },
    verifiedSupport: support,
    documentId: "projection-qualified-loop",
  });
  expect(checkedLoop?.knowledgeContext?.guidance).toContain("Always read the supporting source");
  expect(
    (await createGatewayLoopReadPort(db, () => 20).fetch("qualified-loop"))?.knowledgeContext,
  ).toMatchObject({
    answerPolicy: { mode: "source_checks" },
    verifiedSupport: [],
    chronology: { timeline: [{ window: "expired", reason: "outside_interval" }] },
  });
  expect(reads.snapshot(context)).toEqual([]);
  const fetched = await tools
    .find((entry) => entry.name === "fetch_many")!
    .invoke({ documents: [{ documentId: serialized.loop.knowledgeContext.documentId }] }, context);
  expect(fetched).toMatchObject({
    kind: "document.batch",
    items: [{ kind: "document", ref: { documentId: "projection-qualified-loop" } }],
  });
  expect(reads.snapshot(context).map((read) => read.documentId)).toEqual([
    "projection-qualified-loop",
  ]);
});

it.each([
  "literal",
  "unverified",
  "inferred",
  "changed-source",
  "deleted-source",
  "missing-owner",
  "withdrawn",
])("excludes %s loop proof from qualified support", async (mode) => {
  projectedLoop("excluded-loop", ["evidence"], true);
  db.prepare(
    "UPDATE knowledge_dependencies SET relation='supports' WHERE node_id='excluded-loop'",
  ).run();
  db.prepare("UPDATE knowledge_claims SET verification='verified',verifier=? WHERE node_id=?").run(
    CONTEXTUAL_VERIFIER,
    "excluded-loop",
  );
  expect(
    (await createGatewayLoopReadPort(db).fetch("excluded-loop"))?.knowledgeContext?.verifiedSupport,
  ).toHaveLength(1);
  if (mode === "literal")
    db.prepare("UPDATE knowledge_claims SET verifier='entailment-verifier'").run();
  if (mode === "unverified")
    db.prepare("UPDATE knowledge_claims SET verification='unverified'").run();
  if (mode === "inferred")
    db.prepare("UPDATE knowledge_claims SET epistemic_status='inferred'").run();
  if (mode === "changed-source")
    db.prepare("UPDATE documents SET content_hash='v2' WHERE id='evidence'").run();
  if (mode === "deleted-source")
    db.prepare(
      "UPDATE knowledge_source_revisions SET deleted=1 WHERE document_id='evidence'",
    ).run();
  if (mode === "missing-owner") db.prepare("DELETE FROM open_loops WHERE id='excluded-loop'").run();
  if (mode === "withdrawn")
    db.prepare(
      "UPDATE knowledge_nodes SET fields_json=json_set(fields_json,'$.withdrawn',json('true')) WHERE id='excluded-loop'",
    ).run();
  const result = await createGatewayLoopReadPort(db).fetch("excluded-loop");
  expect(result?.knowledgeContext?.verifiedSupport ?? []).toEqual([]);
  if (result)
    expect(result.knowledgeContext).toMatchObject({ answerPolicy: { mode: "source_checks" } });
});

it("requires source checks for unmirrored loops without exposing unavailable projection pointers", async () => {
  projectedLoop("unmirrored-loop", ["evidence"], true);
  db.prepare("DELETE FROM documents WHERE external_id=? AND source_id=?").run(
    "unmirrored-loop",
    KNOWLEDGE_SOURCE_ID,
  );
  const result = await createGatewayLoopReadPort(db).fetch("unmirrored-loop");
  expect(result?.knowledgeContext).toMatchObject({
    answerPolicy: { mode: "source_checks" },
    verifiedSupport: [],
  });
  expect(result?.knowledgeContext?.guidance).toContain("Check source documents");
  expect(result?.knowledgeContext).not.toHaveProperty("documentId");
});

// A puppet of the interactive agent answering "when does the observatory
// open?": it reads the maintained page, then follows the claim it uses to the
// source document named in what the model actually sees, and answers from that.
it("lets an interactive wiki read be followed to the source behind a claim", async () => {
  page("overview");
  const documentPort = createGatewayDocumentPort(db);
  const reads = new CitationReads();
  const tools = buildBuiltinTools({
    citationReads: reads,
    ports: {
      document: documentPort,
      search: {
        search: async () => {
          throw new Error("Search is not used");
        },
      },
    },
  });
  const service = new KnowledgeService({
    db,
    writeGate: directKnowledgeGate(db),
    getSettings: () => resolveBrainSettings(),
    getEntailmentVerifier: () => Promise.resolve(null),
    clock: () => 100,
    log: createLogger("knowledge-trail-test"),
  });
  const [knowledgeFetch] = adaptInteractiveKnowledgeReads(
    buildKnowledgeTools(service, { runId: "interactive-trail-test" }).filter(
      (tool) => tool.name === "knowledge_fetch",
    ),
    tools,
    documentPort.supportsKnowledgeAliases === true,
  );
  const fetchMany = tools.find((tool) => tool.name === "fetch_many")!;

  const pageRead = JSON.parse(
    serializeToolResultForModel(await knowledgeFetch!.invoke({ id: "wiki:overview" }, context)),
  );
  const provenance = pageRead.items[0].document.knowledgeContext.provenance;
  const claim = provenance.claims.find((c: { excerpt: string }) =>
    c.excerpt.includes("opens Saturday"),
  );
  const sources = provenance.items
    .filter((item: { claimId: string }) => item.claimId === claim.id)
    .map((item: { documentId: string }) => ({ documentId: item.documentId }));
  expect(sources).toEqual([{ documentId: "evidence" }]);

  const sourceRead = JSON.parse(
    serializeToolResultForModel(await fetchMany.invoke({ documents: sources }, context)),
  );
  expect(sourceRead.items[0].document).toMatchObject({
    id: "evidence",
    content: "The observatory opens Saturday.",
  });
  expect(reads.snapshot(context).map((row) => row.documentId)).toEqual([
    "projection-overview",
    "evidence",
  ]);
});

// Search returns a maintained page under its projection's document id; the
// interactive read must open the page from that id, and only a page.
it("opens a maintained page from its search hit's document id, and nothing else", async () => {
  page("overview");
  const documentPort = createGatewayDocumentPort(db);
  const reads = new CitationReads();
  const tools = buildBuiltinTools({
    citationReads: reads,
    ports: {
      document: documentPort,
      search: {
        search: async () => {
          throw new Error("Search is not used");
        },
      },
    },
  });
  const service = new KnowledgeService({
    db,
    writeGate: directKnowledgeGate(db),
    getSettings: () => resolveBrainSettings(),
    getEntailmentVerifier: () => Promise.resolve(null),
    clock: () => 100,
    log: createLogger("knowledge-hit-test"),
  });
  const canonical = buildKnowledgeTools(service, { runId: "interactive-hit-test" }).filter(
    (tool) => tool.name === "knowledge_fetch",
  );
  const [tool] = adaptInteractiveKnowledgeReads(
    canonical,
    tools,
    documentPort.supportsKnowledgeAliases === true,
    documentPort.knowledgePageRef?.bind(documentPort),
  );
  expect(tool!.summarize?.({ id: "projection-overview" })).toBe("overview");
  expect(await tool!.invoke({ id: "projection-overview" }, context)).toMatchObject({
    kind: "document.batch",
    items: [{ kind: "document", ref: { documentId: "projection-overview" } }],
  });
  const other = { ...context, messageId: "non-page" };
  expect(await tool!.invoke({ id: "evidence" }, other)).toMatchObject({
    kind: "error",
    code: "knowledge_read_unavailable",
  });
  expect(reads.snapshot(other)).toEqual([]);
  expect(documentPort.knowledgePageRef?.("evidence")).toBeNull();
  expect(documentPort.knowledgePageRef?.("projection-overview")).toBe("wiki:overview");
});

it("brings a buried claim and its joint and contrary evidence into one read without widening citations", async () => {
  document("premise", "notes", "The café only permits ticket holders.");
  document("objection", "notes", "The café may close for painting.");
  const node = saveKnowledgeNode(
    db,
    {
      id: "facilities",
      kind: "wiki",
      title: "Facilities",
      expectedRevision: 0,
      markdown: [
        ...Array.from(
          { length: 38 },
          (_, i) =>
            `<claim id="a${i}" refs="source:evidence">The observatory opens Saturday for group ${i}.</claim>`,
        ),
        '<claim id="tail" refs="source:evidence source:premise source:objection">The café opens to ticket holders on Saturday.</claim>',
      ].join("\n"),
      inputVersions: { "source:evidence": "v1", "source:premise": "v1", "source:objection": "v1" },
      claims: [{ id: "tail", relations: { "source:objection": "contradicts" } }],
    },
    10,
  ).node;
  db.prepare("UPDATE knowledge_claims SET verification='verified',verifier=?").run(
    CONTEXTUAL_VERIFIER,
  );
  const projection = buildKnowledgeDocumentInput(node);
  document(
    "facilities-mirror",
    projection.sourceId,
    projection.content,
    projection.metadata,
    node.id,
  );
  const port = createGatewayDocumentPort(db);
  const reads = new CitationReads();
  const tools = buildBuiltinTools({
    citationReads: reads,
    ports: { document: port, search: { search: vi.fn() } },
  });
  const service = new KnowledgeService({
    db,
    writeGate: directKnowledgeGate(db),
    getSettings: () => resolveBrainSettings(),
    clock: () => 100,
    log: createLogger("knowledge-read-test"),
  });
  const adapter = adaptInteractiveKnowledgeReads(
    buildKnowledgeTools(service, { runId: "focus" }),
    tools,
    true,
    port.knowledgePageRef,
  ).find((entry) => entry.name === "knowledge_fetch")!;
  const plain = await adapter.invoke({ id: "facilities" }, context);
  const before = reads.snapshot(context);
  expect(serializeToolResultForModel(plain)).not.toContain('"claimId":"tail"');
  const identity = { ...context, messageId: "focused" };
  const recorder = recordStatements(db);
  const focused = toolResultSchema.parse(
    await adapter
      .invoke(
        {
          id: "facilities-mirror",
          question: "Who can enter the cafe?",
        },
        identity,
      )
      .finally(recorder.stop),
  );
  expect(
    ledgerScans(db, recorder.statements, ["knowledge_claims", "knowledge_dependencies"]),
  ).toEqual([]);
  expect(focused).toMatchObject({
    kind: "document.batch",
    items: [
      {
        document: {
          knowledgeContext: {
            answerPolicy: { mode: "source_checks" },
            verifiedSupport: [],
            provenance: {
              truncated: true,
              claims: [{ id: "tail", supportLogic: "all" }],
              items: [
                { documentId: "evidence", relation: "supports" },
                { documentId: "objection", relation: "contradicts" },
                { documentId: "premise", relation: "supports" },
              ],
            },
            chronology: {
              timeline: [
                { claimId: "tail", reason: "conflict", supportItems: [0, 2], conflictItems: [1] },
              ],
            },
          },
        },
      },
    ],
  });
  expect(serializeToolResultForModel(focused).length).toBeLessThan(
    serializeToolResultForModel(plain).length / 2,
  );
  expect(reads.snapshot(identity)).toEqual(before);
  expect(reads.snapshot(identity).map((read) => read.documentId)).toEqual(["facilities-mirror"]);
  expect(reads.resolveDetailed(identity, (await port.fetch("wiki:facilities"))!)).toEqual({
    ok: true,
  });
  expect(reads.resolveDetailed(identity, (await port.fetch("premise"))!)).toMatchObject({
    ok: false,
    reason: "unread",
  });
  const exact = { ...context, messageId: "linked" };
  const linked = await adapter.invoke({ id: "facilities-mirror", claimId: "tail" }, exact);
  expect(linked).toMatchObject({
    items: [
      {
        document: {
          knowledgeContext: {
            linkedClaim: { claimId: "tail", currentVersion: 1 },
            answerPolicy: { mode: "source_checks" },
            chronology: {
              timeline: [
                { claimId: "tail", reason: "conflict", supportItems: [0, 2], conflictItems: [1] },
              ],
            },
          },
        },
      },
    ],
  });
  expect(reads.snapshot(exact)).toEqual(before);
  const historical = { ...context, messageId: "focused-history" };
  expect(
    toolResultSchema.parse(
      await adapter.invoke({ id: "wiki:facilities", question: "cafe", asOf: 0 }, historical),
    ),
  ).toMatchObject({
    kind: "document.batch",
    items: [
      {
        document: {
          knowledgeContext: {
            answerPolicy: { mode: "source_checks", asOf: 0 },
            verifiedSupport: [],
            chronology: {
              asOf: 0,
              timeline: [
                {
                  claimId: "tail",
                  reason: "unknown_interval",
                  supportItems: [0, 2],
                  conflictItems: [1],
                },
              ],
            },
          },
        },
      },
    ],
  });
  expect(reads.snapshot(historical)).toEqual(before);
  db.exec("UPDATE knowledge_source_revisions SET deleted=1 WHERE document_id='premise'");
  const removed = { ...context, messageId: "gone" };
  expect(await adapter.invoke({ id: "facilities-mirror", claimId: "tail" }, removed)).toMatchObject(
    { code: "knowledge_read_unavailable" },
  );
  expect(reads.snapshot(removed)).toEqual([]);
  expect(await adapter.invoke({ id: "facilities", question: "cafe" }, identity)).toMatchObject({
    kind: "error",
  });
});

it("qualifies a complete focus beyond the first sixteen but withholds permission for partial matches", async () => {
  page(
    "ledgers",
    [
      ...Array.from(
        { length: 24 },
        (_, i) => `<claim id="c${i}" refs="source:evidence">Saturday booking ${i}.</claim>`,
      ),
      '<claim id="z" refs="source:evidence">Saturday booking for the amphitheatre.</claim>',
    ].join("\n"),
  );
  db.prepare("UPDATE knowledge_claims SET verification='verified',verifier=?").run(
    CONTEXTUAL_VERIFIER,
  );
  const port = createGatewayDocumentPort(db);
  const broad = await port.fetch("wiki:ledgers", { knowledgeFocus: { question: "Saturday" } });
  expect(broad?.document).toMatchObject({
    knowledgeContext: {
      answerPolicy: { mode: "source_checks" },
      verifiedSupport: expect.arrayContaining([
        expect.objectContaining({ ref: "wiki:ledgers#claim:c0" }),
      ]),
      provenance: { truncated: true },
    },
  });
  expect(broad?.readSnapshot?.focusedAuthorities).toBeUndefined();
  const linked = await port.fetch("wiki:ledgers", {
    knowledgeFocus: { question: "", claimId: "z" },
  });
  expect(linked?.document).toMatchObject({
    knowledgeContext: {
      answerPolicy: { mode: "source_checks" },
      verifiedSupport: [],
      provenance: { claims: [{ id: "z" }] },
    },
  });
  expect(linked?.readSnapshot?.focusedAuthorities).toBeUndefined();
  // The ordinary read has no room for z. Only a fresh, complete evaluation
  // of this precise claim can authorize its use without reopening sources.
  const targeted = await port.fetch("wiki:ledgers", {
    knowledgeFocus: { question: "amphitheatre" },
  });
  expect(targeted?.document).toMatchObject({
    knowledgeContext: {
      answerPolicy: { mode: "verified_support" },
      verifiedSupport: [{ ref: "wiki:ledgers#claim:z" }],
      provenance: { claims: [{ id: "z" }], items: [{ claimId: "z", documentId: "evidence" }] },
    },
  });
  expect(targeted?.readSnapshot?.focusedAuthorities?.get("wiki:ledgers#claim:z")).toBeDefined();
  const checks = createGatewayDocumentPort(db, undefined, { allowVerifiedAnswers: false });
  const disabled = await checks.fetch("wiki:ledgers", {
    knowledgeFocus: { question: "amphitheatre" },
  });
  expect(disabled?.document).toMatchObject({
    knowledgeContext: { answerPolicy: { mode: "source_checks" }, verifiedSupport: [] },
  });
  expect(disabled?.readSnapshot?.focusedAuthorities).toBeUndefined();
});

it("selects evidence at the requested time before clipping and keeps earlier authority separate", async () => {
  page(
    "periods",
    Array.from(
      { length: 38 },
      (_, i) =>
        `<claim id="period${String(i).padStart(2, "0")}" refs="source:evidence">${i === 36 ? "QR-0371 confirmed." : `Saturday bookings QR-0371 for shift ${i}.`}</claim>`,
    ).join("\n"),
  );
  db.prepare(
    `UPDATE knowledge_claims SET verification='verified',verifier=?,
    valid_from=CAST(substr(id,-2) AS INTEGER),valid_until=CAST(substr(id,-2) AS INTEGER)+1`,
  ).run(CONTEXTUAL_VERIFIER);
  const result = await createGatewayDocumentPort(db).fetch("wiki:periods", {
    knowledgeFocus: { question: "Saturday bookings QR-0371", asOf: 36 },
  });
  expect(result?.document).toMatchObject({
    knowledgeContext: {
      answerPolicy: { mode: "source_checks", asOf: 36 },
      verifiedSupport: [],
      chronology: {
        timeline: expect.arrayContaining([
          expect.objectContaining({ claimId: "period36", window: "active" }),
        ]),
      },
      provenance: {
        truncated: true,
        items: expect.arrayContaining([expect.objectContaining({ claimId: "period36" })]),
      },
    },
  });
});

it("retains enclosing claims and only the original verified exceptions when focused", async () => {
  page(
    "nested",
    '<claim id="parent" refs="source:evidence">Only on Saturdays. <claim id="child" refs="source:evidence">Telescope access.</claim></claim>\n<claim id="other" refs="source:evidence">Parking.</claim>',
  );
  db.prepare("UPDATE knowledge_claims SET verification='verified',verifier=?").run(
    CONTEXTUAL_VERIFIER,
  );
  for (const allowVerifiedAnswers of [true, false]) {
    const port = createGatewayDocumentPort(db, undefined, { allowVerifiedAnswers });
    const result = await port.fetch("wiki:nested", { knowledgeFocus: { question: "Telescope" } });
    expect(result?.document).toMatchObject({
      knowledgeContext: {
        answerPolicy: { mode: allowVerifiedAnswers ? "verified_support" : "source_checks" },
        verifiedSupport: [{ ref: "wiki:nested#claim:parent" }, { ref: "wiki:nested#claim:child" }],
        provenance: {
          claims: expect.arrayContaining([
            expect.objectContaining({ id: "child" }),
            expect.objectContaining({ id: "parent" }),
          ]),
        },
      },
    });
  }
});

it("treats a matching phrase as a lead when a requested reference was not found", async () => {
  page("tickets");
  db.prepare("UPDATE knowledge_claims SET verification='verified',verifier=?").run(
    CONTEXTUAL_VERIFIER,
  );
  const port = createGatewayDocumentPort(db);
  const result = await port.fetch("wiki:tickets", {
    knowledgeFocus: { question: "Saturday access with QR-0371" },
  });
  expect(result?.document).toMatchObject({
    knowledgeContext: {
      answerPolicy: { mode: "source_checks" },
      provenance: { claims: [{ id: "opening" }] },
    },
  });
});

async function pendingPageCitation(reads: CitationReads, documentId: string, historical = false) {
  const publication: NonNullable<ToolContext["citationPublication"]> = {};
  const scope: ToolContext = {
    ...context,
    caller: { kind: "operator" },
    ...(historical ? { priorRecallIds: new Set([documentId]) } : {}),
    citationPublication: publication,
  };
  const tools = buildBuiltinTools({
    experimental: true,
    checkOwnerQuotes: () => true,
    citationReads: reads,
    ports: {
      document: createGatewayDocumentPort(db),
      search: createGatewaySearchPort(
        {} as Parameters<typeof createGatewaySearchPort>[0],
        undefined,
        db,
      ),
    },
  });
  const result = await tools
    .find((t) => t.name === "annotate_many")!
    .invoke({ annotations: [{ documentId }] }, scope);
  expect(result).toMatchObject({ items: [{ kind: "annotate.recorded" }] });
  return () => {
    publication.check?.();
    return result;
  };
}

function interactivePageReader(documentReadChars?: number) {
  const port = createGatewayDocumentPort(db);
  const reads = new CitationReads();
  const tools = buildBuiltinTools({
    citationReads: reads,
    documentReadChars,
    ports: { document: port, search: { search: vi.fn() } },
  });
  const service = new KnowledgeService({
    db,
    writeGate: directKnowledgeGate(db),
    getSettings: () => resolveBrainSettings(),
    clock: () => 100,
    log: createLogger("knowledge-read-test"),
  });
  const adapter = adaptInteractiveKnowledgeReads(
    buildKnowledgeTools(service, { runId: "historical" }),
    tools,
    true,
    port.knowledgePageRef,
  ).find((entry) => entry.name === "knowledge_fetch")!;
  const annotate = tools.find((entry) => entry.name === "annotate_many")!;
  const fetchMany = tools.find((entry) => entry.name === "fetch_many")!;
  return { adapter, reads, annotate, port, fetchMany };
}

function lampLibrary(extraTitle?: string) {
  const records = [
    [
      "apricot",
      "Crate of enamel lamps, wrapped in newsprint.",
      "The apricot crate holds enamel lamps.",
    ],
    ["topaz", "Linen covers for the lamps at the winter hall.", "Topaz. Lamps wear linen covers."],
    ["opal", "Hang lamps in pairs at the door.", "Opal. Hang lamps by the door."],
    [
      "mica",
      "The folded shades for the balcony came from the music room.",
      "Mica. Shades for the balcony.",
    ],
    [
      "pearl",
      "Bring the amber ladder when collecting the last crate. Spare lamps inside.",
      "Pearl. Portable lights.",
    ],
  ] as const;
  for (const [id, body] of records) document(id, "notes", body);
  if (extraTitle) db.prepare("UPDATE documents SET title=? WHERE id='pearl'").run(extraTitle);
  const node = saveKnowledgeNode(
    db,
    {
      id: "lighting",
      kind: "wiki",
      title: "Lighting",
      expectedRevision: 0,
      markdown: records
        .map(([id, , text]) => `<claim id="${id}" refs="source:${id}">${text}</claim>`)
        .join("\n"),
      inputVersions: Object.fromEntries(
        records.map(([id]) => ["source:" + id, readKnowledgeSourceRevision(db, id)!]),
      ),
    },
    10,
  ).node;
  const projection = buildKnowledgeDocumentInput(node);
  document(
    "projection-lighting",
    projection.sourceId,
    projection.content,
    projection.metadata,
    node.id,
  );
  db.prepare(
    "UPDATE knowledge_claims SET verification='verified',verifier=? WHERE node_id='lighting'",
  ).run(CONTEXTUAL_VERIFIER);
}

it("ranks an omitted original as a lead without granting a source read or a new proof", async () => {
  lampLibrary();
  const { adapter, port, reads } = interactivePageReader();
  const question = "lamps amber ladder";
  const result = await adapter.invoke({ id: "lighting", question }, context);
  const view = JSON.parse(serializeToolResultForModel(result)).items[0].document.knowledgeContext;
  expect(view.answerPolicy.mode).toBe("verified_support");
  expect(view.provenance.items[0]).toMatchObject({ claimId: "pearl", documentId: "pearl" });
  expect(view.provenance.claims[0]).toMatchObject({ id: "pearl", verification: "unverified" });
  expect(view.chronology.timeline).toContainEqual(
    expect.objectContaining({ claimId: "pearl", supportItems: [0] }),
  );
  const ordinary = await port.fetch("wiki:lighting", { knowledgeFocus: { question: "lamps" } });
  const expanded = await port.fetch("wiki:lighting", { knowledgeFocus: { question } });
  const authorities = expanded?.readSnapshot?.focusedAuthorities;
  expect(authorities?.size).toBe(3);
  expect(authorities).toEqual(ordinary?.readSnapshot?.focusedAuthorities);
  expect(view.verifiedSupport.map((row: { ref: string }) => row.ref)).toEqual([
    ...authorities!.keys(),
  ]);
  expect(reads.snapshot(context).map((r) => r.documentId)).toEqual(["projection-lighting"]);
  expect(reads.resolveDetailed(context, (await port.fetch("pearl"))!)).toMatchObject({
    ok: false,
    reason: "unread",
  });
  const only = await adapter.invoke({ id: "lighting", question: "amber ladder" }, context);
  expect(only).toMatchObject({
    items: [
      {
        document: {
          knowledgeContext: {
            answerPolicy: { mode: "source_checks" },
            verifiedSupport: [],
            provenance: { items: [{ documentId: "pearl" }] },
          },
        },
      },
    ],
  });
});

it("drops an optional original before it costs a complete page on a capped transport", async () => {
  lampLibrary();
  const { adapter, reads } = interactivePageReader();
  const options = { timeZone: "Asia/Tokyo" };
  const invoke = (question: string, ctx: ToolContext) =>
    adapter.invoke({ id: "lighting", question }, ctx);
  const ordinary = await invoke("lamps", { ...context, ...options });
  const size = serializeToolResultForModel(ordinary, options).length;
  const query = "lamps amber ladder";
  const rich = await invoke(query, { ...context, ...options });
  const cap = serializeToolResultForModel(rich, options).length;
  expect(cap).toBeGreaterThan(size);
  const limited = (maxCharacters: number) => ({
    ...context,
    ...options,
    messageId: "bounded",
    structuredReadDelivery: { maxCharacters, stage: () => {} },
  });
  const reduced = await invoke(query, limited(size));
  const fitted = fitToolResultForModel(reduced, size, options);
  expect(fitted.shrink).toBeUndefined();
  expect(fitted.text).toEqual(serializeToolResultForModel(ordinary, options));
  expect(reads.snapshot(limited(size)).map((r) => r.documentId)).toEqual(["projection-lighting"]);
  expect(serializeToolResultForModel(await invoke(query, limited(cap)), options)).toEqual(
    serializeToolResultForModel(rich, options),
  );
});

it("can still return a short lead when the new top pointer alone would force a cut", async () => {
  lampLibrary("Bright ".repeat(36));
  const { adapter, reads } = interactivePageReader();
  const limited = (maxCharacters: number, messageId: string): ToolContext => ({
    ...context,
    messageId,
    structuredReadDelivery: { maxCharacters, stage: () => {} },
  });
  const read = (question: string, ctx: ToolContext) =>
    adapter.invoke({ id: "lighting", question }, ctx);
  const full = await read("lamps linen", context);
  for (let cap = serializeToolResultForModel(full).length - 1; cap > 0; cap -= 240) {
    const result = await read("lamps linen", limited(cap, "short-" + cap));
    const baseline = serializeToolResultForModel(result);
    expect(result.kind).toBe("document.batch");
    const doc = JSON.parse(baseline).items[0].document;
    if (doc.knowledgeContext.provenance.items.length !== 1) continue;
    expect(doc.knowledgeContext.answerPolicy.mode).toBe("source_checks");
    expect(doc.knowledgeContext.provenance.items[0].documentId).toBe("topaz");
    const ctx = limited(baseline.length, "one-lead");
    const rich = await read("lamps linen amber ladder", ctx);
    const fitted = fitToolResultForModel(rich, baseline.length);
    expect(fitted.shrink).toBeUndefined();
    expect(fitted.text).toBe(baseline);
    expect(reads.snapshot(ctx).map((r) => r.documentId)).toEqual([doc.id]);
    expect(reads.focusedReferences(ctx)?.(doc.id)).toBeUndefined();
    return;
  }
  throw Error("Could not fit a one-group page");
});

it("packs a single-word owner question without enabling any new ranking", async () => {
  lampLibrary();
  const { adapter, reads } = interactivePageReader();
  const args = { id: "lighting", question: "lamps" };
  const raw = serializeToolResultForModel(await adapter.invoke(args, context));
  const limit = raw.length - 1;
  const limited: ToolContext = {
    ...context,
    messageId: "one-word",
    structuredReadDelivery: { maxCharacters: limit, stage: () => {} },
  };
  const fitted = fitToolResultForModel(await adapter.invoke(args, limited), limit);
  expect(fitted.shrink).toBeUndefined();
  const doc = JSON.parse(fitted.text).items[0].document;
  const before = JSON.parse(raw).items[0].document;
  expect(doc.content).toEqual(before.content);
  expect(doc.knowledgeContext.provenance).toEqual(before.knowledgeContext.provenance);
  expect(doc.knowledgeContext.chronology).toBeUndefined();
  expect(reads.focusedReferences(limited)?.(doc.id)).toHaveLength(3);
});

it("preserves a factored proof if an optional original would push it over the cap", async () => {
  lampLibrary();
  const { adapter, reads } = interactivePageReader();
  const invoke = (question: string, ctx: ToolContext) =>
    adapter.invoke({ id: "lighting", question }, ctx);
  const full = serializeToolResultForModel(await invoke("lamps linen", context));
  for (let cap = full.length - 1; cap > 0; cap -= 100) {
    const limited: ToolContext = {
      ...context,
      messageId: "ordinary-" + cap,
      structuredReadDelivery: { maxCharacters: cap, stage: () => {} },
    };
    const base = fitToolResultForModel(await invoke("lamps linen", limited), cap);
    expect(base.shrink).toBeUndefined();
    const doc = JSON.parse(base.text).items[0].document;
    if (!doc.knowledgeContext.verifiedSupportScope) continue;
    const smaller: ToolContext = {
      ...limited,
      messageId: "extra-" + cap,
      structuredReadDelivery: { maxCharacters: base.text.length, stage: () => {} },
    };
    const extra = fitToolResultForModel(
      await invoke("lamps linen amber ladder", smaller),
      base.text.length,
    );
    expect(extra.text).toBe(base.text);
    expect(reads.focusedReferences(smaller)?.(doc.id)).toHaveLength(3);
    return;
  }
  throw Error("Could not fit a shared scope");
});

it("keeps the entire proof when removing a redundant timeline is enough", async () => {
  lampLibrary();
  const { adapter, port, reads } = interactivePageReader();
  const options = { timeZone: "Asia/Tokyo" };
  const args = { id: "lighting", question: "lamps linen" };
  const initial = await adapter.invoke(args, { ...context, ...options });
  const full = serializeToolResultForModel(initial, options);
  const cap = full.length - 1;
  expect(fitToolResultForModel(initial, cap, options).shrink?.cut).toBe(true);
  const callbacks: Array<() => void> = [];
  const limited: ToolContext = {
    ...context,
    ...options,
    messageId: "fitted",
    structuredReadDelivery: {
      maxCharacters: cap,
      stage: () => {
        throw Error("Unexpected receipt");
      },
    },
    deliverDocumentRead: (id, commit, index) => {
      expect([id, index]).toEqual(["projection-lighting", 0]);
      callbacks.push(commit);
    },
  };
  const fitted = fitToolResultForModel(await adapter.invoke(args, limited), cap, options);
  expect(fitted.shrink).toBeUndefined();
  const doc = JSON.parse(fitted.text).items[0].document;
  const original = JSON.parse(full).items[0].document;
  expect(doc.content).toBe(original.content);
  expect(doc.content).toContain("balcony");
  const view = doc.knowledgeContext;
  const prior = original.knowledgeContext;
  expect(prior.verifiedSupport).toHaveLength(3);
  expect(view.provenance).toEqual(prior.provenance);
  expect(view.answerPolicy.mode).toBe("verified_support");
  expect(view.verifiedSupport).toEqual(prior.verifiedSupport);
  expect(view.chronology).toBeUndefined();
  const refs = view.provenance.items
    .map(({ claimId }: { claimId: string }) => "wiki:lighting#claim:" + claimId)
    .sort();
  expect(refs).toContain("wiki:lighting#claim:topaz");
  expect(view.verifiedSupport.map((p: { ref: string }) => p.ref).sort()).toEqual(refs);
  expect(callbacks).toHaveLength(1);
  expect(reads.snapshot(limited)).toEqual([]);
  expect(reads.focusedReferences(limited)?.(doc.id)).toEqual([]);
  callbacks[0]!();
  expect(reads.focusedReferences(limited)?.(doc.id)?.sort()).toEqual(refs);
  expect(reads.snapshot(limited).map((r) => [r.documentId, r.full])).toEqual([[doc.id, true]]);
  const check = () => port.fetch(doc.id, { focusedReferences: reads.focusedReferences(limited) });
  const again = (await check())!;
  expect(reads.resolveDetailed(limited, again)).toEqual({ ok: true });
  expect(
    reads.resolveDetailed(limited, {
      ...again,
      readSnapshot: { ...again.readSnapshot!, focusedAuthorities: undefined },
    }),
  ).toMatchObject({ ok: false, reason: "changed" });
  db.exec("UPDATE documents SET content='moved', content_hash='v2' WHERE id='topaz'");
  expect(await check()).toBeNull();
});

it("requires original reads when even one real question match is removed to fit the cap", async () => {
  lampLibrary();
  const { adapter, reads } = interactivePageReader();
  const args = { id: "lighting", question: "lamps enamel" };
  const raw = await adapter.invoke(args, context);
  const full = serializeToolResultForModel(raw);
  const original = JSON.parse(full).items[0].document;
  const prior = original.knowledgeContext;
  expect(prior.provenance.items).toHaveLength(3);
  expect(prior.verifiedSupport).toHaveLength(3);
  let factored = false;
  for (let maxCharacters = full.length - 1; maxCharacters > 0; maxCharacters -= 160) {
    const limited: ToolContext = {
      ...context,
      messageId: "smaller-" + maxCharacters,
      structuredReadDelivery: { maxCharacters, stage: () => {} },
    };
    const result = await adapter.invoke(args, limited);
    const fitted = fitToolResultForModel(result, maxCharacters);
    expect(fitted.shrink).toBeUndefined();
    const doc = JSON.parse(fitted.text).items[0].document;
    const view = doc.knowledgeContext;
    if (view.verifiedSupportScope) {
      factored = true;
      expect(view.guidance).toContain("verifiedSupport by #claim:id");
      expect(view.provenance.claims.every((claim: object) => !("excerpt" in claim))).toBe(true);
      const { semantics, ...scope } = view.verifiedSupportScope;
      expect(
        view.verifiedSupport.map((row: { text: string }) => ({
          ...row,
          text: JSON.stringify({
            statement: JSON.stringify({ claim: row.text, ...scope }),
            semantics,
          }),
        })),
      ).toEqual(prior.verifiedSupport);
      expect(view.answerPolicy.mode).toBe("verified_support");
      expect(reads.focusedReferences(limited)?.(doc.id)?.length).toBe(3);
      expect(view.provenance.items).toEqual(prior.provenance.items);
      expect(
        view.provenance.claims.map((claim: { id: string; excerpt?: string }) => ({
          ...claim,
          excerpt:
            claim.excerpt ??
            view.verifiedSupport.find(
              (row: { ref: string }) => row.ref === "wiki:lighting#claim:" + claim.id,
            )?.text,
          ...view.provenance.sharedClaimFields,
        })),
      ).toEqual(prior.provenance.claims);
    }
    if (view.provenance.items.length === 3) continue;
    expect(factored).toBe(true);
    expect(doc.content).toBe(original.content);
    expect(view.provenance.items).toEqual(prior.provenance.items.slice(0, 2));
    expect(view.provenance.claims).toEqual(prior.provenance.claims.slice(0, 2));
    expect(view.provenance.truncated).toBe(true);
    expect(view.supportCoverage.truncated).toBe(true);
    expect(view.answerPolicy.mode).toBe("source_checks");
    expect(view.guidance).toContain("source_checks");
    expect(view.guidance).not.toContain("answer directly");
    expect(view.verifiedSupport).toEqual([]);
    expect(reads.focusedReferences(limited)?.(doc.id)).toBeUndefined();
    expect(reads.snapshot(limited).map((r) => [r.documentId, r.full])).toEqual([[doc.id, true]]);
    return;
  }
  throw Error("Could not fit a two-group page");
});

it("cannot squeeze a body or split a combined proof for the sake of delivery", async () => {
  lampLibrary();
  const { adapter, reads, port } = interactivePageReader();
  const question = "lamps enamel";
  const capped: ToolContext = {
    ...context,
    messageId: "too-small",
    structuredReadDelivery: { maxCharacters: 180, stage: () => {} },
    deliverDocumentRead: () => {},
  };
  const raw = await adapter.invoke({ id: "lighting", question }, capped);
  expect(fitToolResultForModel(raw, 180).shrink?.cut).toBe(true);
  expect(reads.snapshot(capped)).toEqual([]);
  expect(reads.focusedReferences(capped)?.("projection-lighting")).toEqual([]);
  expect(
    (await port.fetch("wiki:lighting", { knowledgeFocus: { question } }))?.smallerKnowledgeViews,
  ).toBeDefined();
  db.exec(
    "UPDATE knowledge_dependencies SET ref='source:opal' WHERE node_id='lighting' AND claim_id='topaz'",
  );
  expect(
    (await port.fetch("wiki:lighting", { knowledgeFocus: { question } }))?.smallerKnowledgeViews,
  ).toBeUndefined();
});

it("excludes hidden caption text and skips uncertain, dated, exact-link and restricted reads", async () => {
  lampLibrary();
  const { adapter } = interactivePageReader();
  const question = "amber ladder";
  const invoke = (fields: object = {}) =>
    adapter.invoke({ id: "lighting", question, ...fields }, context);
  const empty = { items: [{ document: { knowledgeContext: { provenance: { items: [] } } } }] };
  expect(await invoke({ asOf: 35 })).toMatchObject(empty);
  expect(await invoke({ question: "amber ladder BK-0741" })).toMatchObject(empty);
  expect(await adapter.invoke({ id: "lighting", claimId: "mica" }, context)).toMatchObject({
    items: [
      { document: { knowledgeContext: { provenance: { items: [{ documentId: "mica" }] } } } },
    ],
  });
  const restricted = createGatewayDocumentPort(db, undefined, { allowVerifiedAnswers: false });
  expect(await restricted.fetch("wiki:lighting", { knowledgeFocus: { question } })).toMatchObject({
    document: { knowledgeContext: { provenance: { items: [] } } },
  });
  db.exec(
    "INSERT INTO document_captions VALUES('pearl','A light fixture.','etag','stub',1,'2026-01-01',1)",
  );
  expect(await invoke()).toMatchObject(empty);
  db.exec("DELETE FROM document_captions WHERE document_id='pearl'");
  for (const change of [
    "valid_until=10",
    "attribution='Another speaker'",
    "verification='unverified'",
    "modality='question'",
  ]) {
    const original = db
      .prepare(
        "SELECT valid_until,attribution,verification,modality FROM knowledge_claims WHERE id='pearl'",
      )
      .get()!;
    db.exec("UPDATE knowledge_claims SET " + change + " WHERE id='pearl'");
    expect(await invoke()).toMatchObject(empty);
    db.prepare(
      "UPDATE knowledge_claims SET valid_until=@valid_until,attribution=@attribution,verification=@verification,modality=@modality WHERE id='pearl'",
    ).run(original);
  }
});

it("follows exact cross-page premises through repeated timetables in the owner's reader", async () => {
  // Four lines share a timetable. The overview links particular services.
  // Its descriptions use a nickname or another language for some lines.
  const lines = ["orchard", "shipyard", "foundry", "pavilion"];
  const cases = [
    [0, "orchard", "pruning"],
    [3, "pavilion", "soundcheck"],
    [6, "foundry", "moulding"],
    [7, "pavilion", "recording"],
    [13, "dry dock", "painting"],
    [24, "verger", "taille"],
    [32, "果樹園", "収穫"],
    [33, "boat repair", "rigging"],
    [34, "fundición", "taller"],
    [35, "pavilion", "rehearsal"],
    [38, "molten metal", "casting"],
    [39, "pavilion", "lighting"],
  ] as const;
  const code = (n: number) => "s" + String(n).padStart(2, "0");
  const original = (n: number) => "ticket-" + ((n * 31 + 11) % 43);
  const segments = Array.from({ length: 40 }, (_, i) => {
    const id = code(i);
    const text = `The ${lines[i % lines.length]} shuttle leaves at 07:${id.slice(1)}.`;
    document(original(i), "notes", text);
    return `<claim id="${id}" refs="source:${original(i)}">${text}</claim>`;
  });
  const refs = cases.map(([n]) => "wiki:shuttles#claim:" + code(n));
  for (const [id, kind, content, dependencies] of [
    ["shuttles", "wiki", segments, segments.map((_, i) => "source:" + original(i))],
    [
      "journeys",
      "root",
      cases.map(
        ([, line, visit], i) =>
          `<claim id="trip${i}" refs="${refs[i]}">${visit} visit via ${line}.</claim>`,
      ),
      refs,
    ],
  ] as const) {
    const node = saveKnowledgeNode(
      db,
      {
        id,
        kind,
        title: id,
        expectedRevision: 0,
        markdown: content.join("\n"),
        inputVersions: Object.fromEntries(
          dependencies.map((ref) => [ref, kind === "wiki" ? "v1" : 1]),
        ),
      },
      10,
    ).node;
    const mirror = buildKnowledgeDocumentInput(node);
    document("projection-" + id, mirror.sourceId, mirror.content, mirror.metadata, id);
  }
  const { adapter, reads, fetchMany } = interactivePageReader();
  const read = async (args: object) => {
    const text = serializeToolResultForModel(await adapter.invoke(args, context));
    const page = JSON.parse(text).items[0].document.knowledgeContext;
    return { page, bytes: Buffer.byteLength(text) };
  };
  const root = await read({ id: "journeys" });
  const rows = root.page.provenance.items as {
    claimId: string;
    documentId: string;
    targetClaimId: string;
  }[];
  const stats = {
    plain: { hits: 0, bytes: 0 },
    question: { hits: 0, bytes: 0 },
    exact: { hits: 0, bytes: 0 },
  };
  for (const [index, [position, line, visit]] of cases.entries()) {
    const link = rows.find((entry) => entry.claimId === "trip" + index)!;
    const id = link.documentId;
    const target = link.targetClaimId;
    expect(target).toBe(code(position));
    for (const [key, args] of [
      ["plain", { id }],
      ["exact", { id, claimId: target }],
      ["question", { id, question: `When does the ${line} shuttle leave for ${visit}?` }],
    ] as const) {
      const { page, bytes } = await read(args);
      const hit = page.provenance.items.some(
        (row: { claimId: string; documentId: string }) =>
          row.claimId === target && row.documentId === original(position),
      );
      stats[key].hits += Number(hit);
      stats[key].bytes += bytes;
      if (key === "exact") {
        expect(page).toMatchObject({
          linkedClaim: { claimId: target, currentVersion: 1 },
          answerPolicy: { mode: "source_checks" },
          verifiedSupport: [],
          provenance: {
            claims: [{ id: target }],
            items: [{ claimId: target, documentId: original(position) }],
            truncated: true,
          },
        });
        const witness = page.provenance.items[0].documentId;
        expect(reads.snapshot(context).some((r) => r.documentId === witness)).toBe(false);
        expect(
          await fetchMany.invoke({ documents: [{ documentId: witness }] }, context),
        ).toMatchObject({
          items: [
            {
              document: {
                id: original(position),
                content: expect.stringContaining("07:" + target.slice(1)),
              },
            },
          ],
        });
      }
    }
  }
  // Keep the comparison reproducible without requiring the other routes to miss.
  expect(stats.exact.hits).toBe(cases.length);
  for (const other of [stats.plain, stats.question]) {
    expect(stats.exact.hits).toBeGreaterThanOrEqual(other.hits);
    expect(stats.exact.bytes).toBeLessThan(other.bytes);
  }
  // Now start just with the question as the owner does. The gateway has
  // previously checked the root and its cited observations. Neither claim
  // identifiers nor the timetable's internal vocabulary are supplied.
  db.prepare(
    "UPDATE knowledge_claims SET verification='verified',verifier=? WHERE node_id IN ('shuttles','journeys')",
  ).run(CONTEXTUAL_VERIFIER);
  const lookup = db.transaction((query: string) => {
    const opening = ownerLifeOverview(db, 20, 4000, () => {}, undefined, query);
    const data = JSON.parse(opening.text.split("\n").at(-1)!);
    return data.relatedPages[0] as {
      ref: string;
      targetClaimId?: string;
      observedVersion?: number;
    };
  });
  // An overlap with a subject does not identify the correct claim
  // on a crowded page. Keep that choice with the reader.
  for (const [, line, visit] of cases) {
    const route = lookup(`When does the ${line} shuttle leave for ${visit}?`);
    expect(route.ref).toBe("wiki:shuttles");
    expect(route.targetClaimId).toBeUndefined();
  }
  for (const query of [
    "",
    "Which shuttle?",
    "What about my pavilion visit?",
    "pavilion rehearsal and pavilion recording",
  ])
    expect(lookup(query).targetClaimId).toBeUndefined();
});

it("never substitutes another premise for a missing or withdrawn link", async () => {
  page("first");
  page(
    "second",
    '<claim id="other" refs="source:evidence">The observatory opens Saturday.</claim>',
  );
  const { adapter, reads } = interactivePageReader();
  const lookup = (id: string) => adapter.invoke({ id, claimId: "opening" }, context);
  expect(await lookup("second")).toMatchObject({ code: "knowledge_read_unavailable" });
  expect(await lookup("evidence")).toMatchObject({ code: "knowledge_read_unavailable" });
  db.prepare(
    "UPDATE knowledge_nodes SET fields_json=json_set(fields_json,'$.withdrawn',1) WHERE id='first'",
  ).run();
  expect(await lookup("first")).toMatchObject({ code: "knowledge_read_unavailable" });
  expect(reads.snapshot(context)).toEqual([]);
});

it("applies enclosing event bounds through the interactive historical view without disclosing clipped ancestors", async () => {
  page(
    "seasons",
    [
      '<claim id="z_season" refs="source:evidence">Summer only. <claim id="y_policy" refs="source:evidence">Visitor hours. <claim id="a_tower" refs="source:evidence">Tower access.</claim></claim></claim>',
      ...Array.from(
        { length: 34 },
        (_, i) => `<claim id="b${i}" refs="source:evidence">Visit ${i}.</claim>`,
      ),
    ].join("\n"),
  );
  db.exec(`UPDATE knowledge_claims SET valid_from=10,valid_until=20 WHERE id='z_season';
    UPDATE knowledge_claims SET valid_from=0 WHERE id='a_tower'`);
  const { adapter, port } = interactivePageReader();
  db.exec("UPDATE knowledge_claims SET valid_until=15 WHERE id='a_tower'");
  expect(
    await adapter.invoke({ id: "seasons", claimId: "z_season", asOf: 16 }, context),
  ).toMatchObject({ code: "knowledge_read_unavailable" });
  expect(
    await adapter.invoke({ id: "seasons", claimId: "a_tower", asOf: 16 }, context),
  ).toMatchObject({
    items: [
      {
        document: {
          knowledgeContext: {
            chronology: {
              timeline: expect.arrayContaining([
                expect.objectContaining({ claimId: "a_tower", window: "expired" }),
              ]),
            },
          },
        },
      },
    ],
  });
  db.exec("UPDATE knowledge_claims SET valid_until=NULL WHERE id='a_tower'");
  const ordinary = (await port.fetch("wiki:seasons"))?.document;
  expect(ordinary).toMatchObject({
    knowledgeContext: {
      provenance: {
        claims: expect.arrayContaining([
          expect.objectContaining({ id: "a_tower", incomplete: true }),
        ]),
      },
    },
  });
  expect(JSON.stringify(ordinary)).not.toContain('"parentId":"y_policy"');
  for (const [asOf, window] of [
    [9, "future"],
    [10, "active"],
    [20, "expired"],
  ] as const) {
    for (const focus of [{ question: "tower" }, { claimId: "a_tower" }]) {
      const result = await adapter.invoke({ id: "seasons", ...focus, asOf }, context);
      expect(result).toMatchObject({
        items: [
          {
            document: {
              knowledgeContext: {
                answerPolicy: { mode: "source_checks", asOf },
                verifiedSupport: [],
                provenance: {
                  claims: expect.arrayContaining([
                    expect.objectContaining({ id: "a_tower", parentId: "y_policy" }),
                    expect.objectContaining({ id: "y_policy", parentId: "z_season" }),
                  ]),
                },
                chronology: {
                  timeline: expect.arrayContaining([
                    expect.objectContaining({
                      claimId: "a_tower",
                      window,
                      ...(window === "active" ? {} : { reason: "outside_interval" }),
                    }),
                  ]),
                },
              },
            },
          },
        ],
      });
    }
  }
});

it.each([
  ["disputed", "conflict"],
  ["unsupported", "unresolved"],
])(
  "keeps a %s condition on nested claims without blocking an independent fact",
  (status, reason) => {
    page(
      "visits",
      [
        '<claim id="z_pass" refs="source:evidence">A pass is required. <claim id="b_entry" refs="source:evidence">Entry for pass holders. <claim id="a_time" refs="source:evidence">Doors open at noon.</claim></claim></claim>',
        '<claim id="c_parking" refs="source:evidence">Parking is free.</claim>',
      ].join("\n"),
    );
    db.prepare(
      `UPDATE knowledge_claims SET valid_from=0,valid_until=CASE WHEN id='c_parking' THEN 10 END,
      epistemic_status=CASE WHEN id='z_pass' THEN ? ELSE 'asserted' END WHERE node_id='visits'`,
    ).run(status);
    const read = (asOf: number) =>
      readKnowledgeDocumentContext(db, "projection-visits", { asOf })!.chronology!;
    const before = read(9);
    expect(before.unavailable).toBeUndefined();
    expect(before.timeline.map((row) => [row.claimId, row.reason])).toEqual([
      ["a_time", reason],
      ["b_entry", reason],
      ["c_parking", undefined],
      ["z_pass", reason],
    ]);
    expect(read(10).unavailable).toBe("no_uncontested_support");
    db.exec("UPDATE knowledge_claims SET valid_from=NULL WHERE node_id='visits' AND id='z_pass'");
    expect(read(10)).toMatchObject({
      unavailable: "no_uncontested_support",
      timeline: [
        { claimId: "a_time", reason },
        { claimId: "b_entry", reason },
        { claimId: "c_parking", reason: "outside_interval" },
        { claimId: "z_pass", reason: "unknown_interval" },
      ],
    });
  },
);

it("marks the entire visible branch incomplete when an enclosing date fell outside the read", async () => {
  page(
    "gardens",
    [
      '<claim id="z_year" refs="source:evidence">Last season. <claim id="b_pass" refs="source:evidence">Visitors. <claim id="a_hours" refs="source:evidence">Opens at noon.</claim></claim></claim>',
      ...Array.from(
        { length: 36 },
        (_, i) => `<claim id="c${i}" refs="source:evidence">Plot ${i}.</claim>`,
      ),
    ].join("\n"),
  );
  db.exec(
    "UPDATE knowledge_claims SET valid_from=0 WHERE id='a_hours'; UPDATE knowledge_claims SET valid_until=20 WHERE id='z_year'",
  );
  const { port } = interactivePageReader();
  const ordinary = (await port.fetch("wiki:gardens"))?.document;
  expect(ordinary).toMatchObject({
    knowledgeContext: {
      provenance: {
        claims: expect.arrayContaining([
          expect.objectContaining({ id: "a_hours", parentId: "b_pass", incomplete: true }),
          expect.objectContaining({ id: "b_pass", incomplete: true }),
        ]),
      },
      chronology: {
        timeline: expect.arrayContaining([
          expect.objectContaining({ claimId: "a_hours", reason: "support_unavailable" }),
        ]),
      },
    },
  });
  expect(JSON.stringify(ordinary)).not.toContain('"parentId":"z_year"');
});

it("reads a repeated page and its focused proof once per publication and checks every digest", async () => {
  page("hours");
  db.prepare("UPDATE knowledge_claims SET verification='verified',verifier=?").run(
    CONTEXTUAL_VERIFIER,
  );
  const port = createGatewayDocumentPort(db);
  const read = await port.fetch("wiki:hours", { knowledgeFocus: { question: "Saturday" } });
  const { documentId, sourceRevision, version, projectionScope, focusedAuthorities } =
    read!.readSnapshot!;
  expect(focusedAuthorities?.size).toBe(1);
  const projection = { ...projectionScope!, version, focusedAuthorities };
  const row = { documentId, sourceId: read!.ref.sourceId, revision: sourceRevision, projection };
  const check = createGatewaySearchPort(
    {} as Parameters<typeof createGatewaySearchPort>[0],
    undefined,
    db,
  ).originalsCurrent!;
  const duplicate = {
    ...row,
    projection: { ...projection, focusedAuthorities: new Map(focusedAuthorities) },
  };
  const loads = { pages: 0, claims: 0 };
  const recorder = recordStatements(db, (rows) => {
    if (!Array.isArray(rows)) return;
    if (rows.some((r) => r.id === documentId && r.content)) loads.pages++;
    if (rows.some((r) => r.id === "opening" && r.epistemic_status)) loads.claims++;
  });
  try {
    expect(check([row])).toBe(true);
    expect(loads.pages).toBeGreaterThan(0);
    expect(loads.claims).toBeGreaterThan(0);
    const single = { ...loads };
    loads.pages = loads.claims = 0;
    expect(check([row, duplicate])).toBe(true);
    expect(loads).toEqual(single);
  } finally {
    recorder.stop();
  }
  expect(check([row, { ...row, projection: { ...projection, version: "stale" } }])).toBe(false);
  duplicate.projection.focusedAuthorities.set("wiki:hours#claim:opening", "stale");
  expect(check([row, duplicate])).toBe(false);
  db.exec("UPDATE knowledge_claims SET verification='stale' WHERE id='opening'");
  expect(check([row])).toBe(false);
});

it("revalidates several focused reads together even when their combined statements exceed one delivery", async () => {
  const subjects = ["transom", "sternpost"];
  page(
    "boat",
    subjects
      .flatMap((subject) =>
        Array.from(
          { length: 6 },
          (_, i) =>
            `<claim id="${subject}-${i}" refs="source:evidence">${subject} ${i} ${"paint and inspect. ".repeat(60)}</claim>`,
        ),
      )
      .join("\n"),
  );
  db.prepare("UPDATE knowledge_claims SET verification='verified',verifier=?").run(
    CONTEXTUAL_VERIFIER,
  );
  const { adapter, annotate } = interactivePageReader();
  let bytes = 0;
  for (const question of subjects) {
    const result = await adapter.invoke({ id: "boat", question }, context);
    const { items } = z
      .object({
        items: z.array(
          z.object({
            document: z.object({
              knowledgeContext: z.object({
                answerPolicy: z.object({ mode: z.literal("verified_support") }),
                verifiedSupport: z.array(z.unknown()).length(6),
              }),
            }),
          }),
        ),
      })
      .parse(result);
    bytes += Buffer.byteLength(JSON.stringify(items[0]!.document.knowledgeContext.verifiedSupport));
  }
  expect(bytes).toBeGreaterThan(16_384);
  const cite = () =>
    annotate.invoke({ annotations: [{ documentId: "wiki:boat", quote: "transom 0" }] }, context);
  expect(await cite()).toMatchObject({ items: [{ kind: "annotate.recorded" }] });
  db.exec("UPDATE knowledge_claims SET verification='stale' WHERE id='sternpost-5'");
  expect(await cite()).toMatchObject({ items: [{ code: "citation_read_required" }] });
});

it.each(["challenge", "expired", "revoked", "changed"] as const)(
  "rechecks a focused tail proof on citation even if the normal document is unchanged (%s)",
  async (change) => {
    page(
      "admission",
      [
        ...Array.from(
          { length: 38 },
          (_, i) => `<claim id="a${i}" refs="source:evidence">Entry session ${i}.</claim>`,
        ),
        '<claim id="y" refs="source:evidence">The dome has ramps.</claim>',
        '<claim id="z" refs="source:evidence">The planetarium requires a pass.</claim>',
      ].join("\n"),
    );
    db.prepare("UPDATE knowledge_claims SET verification='verified',verifier=?").run(
      CONTEXTUAL_VERIFIER,
    );
    const { adapter, reads, annotate, port } = interactivePageReader();
    const open = (question?: string) => adapter.invoke({ id: "admission", question }, context);
    const cite = (documentId: string) =>
      annotate.invoke({ annotations: [{ documentId }] }, context);
    const original = await port.fetch("wiki:admission");
    const result = toolResultSchema.parse(await open("planetarium access"));
    expect(result).toMatchObject({
      items: [
        {
          document: {
            knowledgeContext: {
              answerPolicy: { mode: "verified_support" },
              verifiedSupport: [{ ref: "wiki:admission#claim:z" }],
            },
          },
        },
      ],
    });
    expect(serializeToolResultForModel(result)).not.toContain("focusedAuthorities");
    // Neither a different focus nor a generic read erases the first proof.
    await open("dome");
    await open();
    const receipts = reads.snapshot(context);
    expect(receipts.map((receipt) => receipt.documentId)).toEqual(["projection-admission"]);
    expect(JSON.stringify(receipts)).not.toMatch(/planetarium|claim:|focusedAuthorities/u);
    expect(await cite("wiki:admission")).toMatchObject({
      items: [{ kind: "annotate.recorded", documentId: "projection-admission" }],
    });
    const publish = await pendingPageCitation(reads, "projection-admission");
    expect(publish()).toMatchObject({ items: [{ kind: "annotate.recorded" }] });
    const pending = await pendingPageCitation(reads, "projection-admission");
    if (change === "challenge") {
      document("correction", "notes", "New entrance rules are awaiting review.");
      recordKnowledgeDiscoveryTargets(
        db,
        {
          sourceId: "correction",
          sourceRevision: readKnowledgeSourceRevision(db, "correction")!,
          nodeIds: ["admission"],
          routes: [
            {
              nodeId: "admission",
              claimId: "z",
              kind: "wiki",
              revision: 1,
              reason: "linked_evidence",
            },
          ],
        },
        20,
      );
    } else if (change === "expired") {
      db.exec("UPDATE knowledge_claims SET valid_until=1 WHERE id='z'");
    } else if (change === "revoked") {
      db.exec("UPDATE knowledge_claims SET verification='unverified' WHERE id='z'");
    } else {
      // A still-qualified clause with a new authority is not the one read.
      db.exec("UPDATE knowledge_claims SET attribution='Ticket office' WHERE id='z'");
    }
    expect((await port.fetch("wiki:admission"))?.readSnapshot?.version).toBe(
      original?.readSnapshot?.version,
    );
    expect(pending()).toMatchObject({ items: [{ code: "citation_read_required" }] });
    const refused = await cite("projection-admission");
    expect(refused).toMatchObject({ items: [{ code: "citation_read_required" }] });
    expect(JSON.stringify(refused)).not.toMatch(/correction|planetarium|claim:/u);
    const refreshed = await open("planetarium");
    if (change === "changed") {
      expect(await cite("wiki:admission")).toMatchObject({
        items: [{ kind: "annotate.recorded" }],
      });
    } else {
      expect(refreshed).toMatchObject({
        items: [
          {
            document: {
              knowledgeContext: {
                answerPolicy: { mode: "source_checks" },
                verifiedSupport: [],
              },
            },
          },
        ],
      });
      expect(JSON.stringify(refreshed)).not.toContain("correction");
      expect(await cite("wiki:admission")).toMatchObject({
        items: [{ code: "citation_read_required" }],
      });
    }
  },
);

it.each([
  { count: 36, padding: "", budget: "reference" },
  { count: 11, padding: "Schedule details. ".repeat(21), budget: "excerpt" },
])(
  "selects an active historical group before the $budget limit even without a question",
  async ({ count, padding }) => {
    document("premise", "notes", "Members can book online.");
    document("objection", "notes", "Repairs may prevent opening.");
    const node = saveKnowledgeNode(
      db,
      {
        id: "archive",
        title: "Visiting arrangements",
        kind: "wiki",
        expectedRevision: 0,
        inputVersions: {
          "source:evidence": "v1",
          "source:premise": "v1",
          "source:objection": "v1",
        },
        markdown: [
          ...Array.from(
            { length: count },
            (_, i) => `<claim id="a${i}" refs="source:evidence">Session ${i}. ${padding}</claim>`,
          ),
          '<claim id="z_parent" refs="source:premise">Members only. <claim id="z_active" refs="source:evidence source:premise source:objection">The dome is open.</claim></claim>',
        ].join("\n"),
        claims: [
          ...Array.from({ length: count }, (_, i) => ({ id: "a" + i, validUntil: 0 })),
          {
            id: "z_active",
            validFrom: 0,
            validUntil: 1,
            relations: { "source:objection": "contradicts" },
          },
        ],
      },
      10,
    ).node;
    const projection = buildKnowledgeDocumentInput(node);
    document(
      "archive-mirror",
      projection.sourceId,
      projection.content,
      projection.metadata,
      node.id,
    );
    const { adapter, reads } = interactivePageReader(128);
    const normal = await adapter.invoke({ id: "archive" }, context);
    const historical = { ...context, messageId: "dated-page" };
    const statements = recordStatements(db);
    const result = toolResultSchema.parse(
      await adapter.invoke({ id: "archive", asOf: 0 }, historical).finally(statements.stop),
    );
    expect(
      ledgerScans(db, statements.statements, ["knowledge_claims", "knowledge_dependencies"]),
    ).toEqual([]);
    expect(result).toMatchObject({
      kind: "document.batch",
      items: [
        {
          document: {
            knowledgeContext: {
              answerPolicy: { mode: "source_checks", asOf: 0 },
              verifiedSupport: [],
              provenance: {
                truncated: true,
                claims: expect.arrayContaining([
                  expect.objectContaining({
                    id: "z_active",
                    excerpt: "The dome is open.",
                    truncated: false,
                  }),
                  expect.objectContaining({ id: "z_parent", truncated: false }),
                ]),
                items: expect.arrayContaining([
                  expect.objectContaining({ claimId: "z_parent", documentId: "premise" }),
                  expect.objectContaining({ claimId: "z_active", documentId: "evidence" }),
                  expect.objectContaining({ claimId: "z_active", documentId: "premise" }),
                  expect.objectContaining({
                    claimId: "z_active",
                    documentId: "objection",
                    relation: "contradicts",
                  }),
                ]),
              },
              chronology: {
                asOf: 0,
                truncated: true,
                timeline: expect.arrayContaining([
                  expect.objectContaining({
                    claimId: "z_active",
                    window: "active",
                    reason: "conflict",
                    supportItems: [0, 2],
                    conflictItems: [1],
                  }),
                  expect.objectContaining({
                    claimId: "z_parent",
                    window: "undated",
                    reason: "unknown_interval",
                  }),
                ]),
              },
            },
          },
        },
      ],
    });
    expect(reads.snapshot(historical)).toEqual(reads.snapshot(context));
    expect(reads.snapshot(historical)).toMatchObject([
      { documentId: "archive-mirror", full: false, spans: [{ offset: 0, length: 128 }] },
    ]);
    expect(await adapter.invoke({ id: "archive", asOf: 1 }, historical)).toMatchObject({
      items: [
        {
          document: {
            knowledgeContext: {
              chronology: { asOf: 1, unavailable: "incomplete_coverage" },
              provenance: { claims: [], items: [], truncated: true },
            },
          },
        },
      ],
    });
    expect(await adapter.invoke({ id: "archive" }, context)).toEqual(normal);
    db.exec("UPDATE knowledge_source_revisions SET deleted=1 WHERE document_id='objection'");
    expect(await adapter.invoke({ id: "archive", asOf: 0 }, historical)).toMatchObject({
      kind: "error",
      code: "knowledge_read_unavailable",
    });
  },
);

it("selects bounded historical evidence in source order, preserving joint supports and conflicts", async () => {
  document("earlier", "notes", "The west dome was booked.");
  document("objection", "notes", "The west dome was under repair.");
  db.exec(
    "UPDATE documents SET source_created_at='2021-01-01' WHERE id='evidence'; UPDATE documents SET source_created_at='2021-01-02' WHERE id='earlier'",
  );
  const node = saveKnowledgeNode(
    db,
    {
      id: "schedule",
      kind: "wiki",
      title: "Opening arrangements",
      expectedRevision: 0,
      markdown:
        '<claim id="old" refs="source:evidence source:earlier">The west dome was booked for Saturday.</claim>\n<claim id="new" refs="source:evidence source:objection">The west dome opens Saturday.</claim>',
      inputVersions: {
        "source:evidence": readKnowledgeSourceRevision(db, "evidence")!,
        "source:earlier": readKnowledgeSourceRevision(db, "earlier")!,
        "source:objection": "v1",
      },
      claims: [
        { id: "old", validFrom: 10, validUntil: 20 },
        { id: "new", validFrom: 20, relations: { "source:objection": "contradicts" } },
      ],
    },
    1,
  ).node;
  db.prepare(
    "UPDATE knowledge_claims SET verification='verified',verifier=? WHERE node_id='schedule'",
  ).run(CONTEXTUAL_VERIFIER);
  const projection = buildKnowledgeDocumentInput(node);
  document(
    "projection-schedule",
    projection.sourceId,
    projection.content,
    projection.metadata,
    node.id,
  );

  // Correct ordering needs source creation times, even if they postdate the event.
  const read = (at: number) =>
    readKnowledgeDocumentContext(db, "projection-schedule", { asOf: at })!;
  expect(read(9).verifiedSupport).toEqual([]);
  expect(read(10)).toMatchObject({
    answerPolicy: { mode: "verified_support", asOf: 10 },
    verifiedSupport: [{ ref: "wiki:schedule#claim:old" }],
    chronology: {
      asOf: 10,
      timeline: [
        { claimId: "old", window: "active", logic: "all", supportItems: [3, 2] },
        { claimId: "new", window: "future", reason: "outside_interval" },
      ],
    },
  });
  expect(read(20)).toMatchObject({
    answerPolicy: { mode: "source_checks", asOf: 20 },
    verifiedSupport: [],
    chronology: {
      unavailable: "no_uncontested_support",
      timeline: [
        { claimId: "old", window: "expired", reason: "outside_interval" },
        { claimId: "new", window: "active", reason: "conflict", conflictItems: [1] },
      ],
    },
  });
  const current = readKnowledgeDocumentContext(db, "projection-schedule");
  expect(current?.verifiedSupport).toEqual([]);
  expect(current?.chronology?.timeline[0]?.window).toBe("expired");
  const { adapter, reads } = interactivePageReader();
  const past = await adapter.invoke({ id: "wiki:schedule", asOf: 12 }, context);
  expect(past).toMatchObject({
    kind: "document.batch",
    items: [
      {
        document: {
          knowledgeContext: {
            answerPolicy: { mode: "source_checks", asOf: 12 },
            verifiedSupport: [],
            chronology: {
              asOf: 12,
              timeline: [
                { claimId: "old", window: "active", supportItems: [3, 2] },
                { claimId: "new", window: "future" },
              ],
            },
            provenance: {
              claims: expect.arrayContaining([
                expect.objectContaining({ excerpt: "The west dome was booked for Saturday." }),
              ]),
            },
          },
        },
      },
    ],
  });
  expect(reads.snapshot(context).map((item) => item.documentId)).toEqual(["projection-schedule"]);
  db.exec("UPDATE knowledge_source_revisions SET deleted=1 WHERE document_id='earlier'");
  expect(await adapter.invoke({ id: "wiki:schedule", asOf: 12 }, context)).toMatchObject({
    kind: "error",
    code: "knowledge_read_unavailable",
  });
});

it("keeps expired enclosing context from conferring current authority on an undated child", () => {
  page(
    "intervals",
    '<claim id="parent" refs="source:evidence">Old timetable. <claim id="child" refs="source:evidence">The observatory opens Saturday.</claim></claim>',
  );
  db.prepare(
    "UPDATE knowledge_claims SET verification='verified',verifier=?,valid_until=CASE WHEN id='parent' THEN 20 END",
  ).run(CONTEXTUAL_VERIFIER);
  const read = (now: number) => readKnowledgeDocumentContext(db, "projection-intervals", { now })!;
  expect(read(19).verifiedSupport).toHaveLength(2);
  expect(read(20).verifiedSupport).toEqual([]);
  expect(
    readKnowledgeDocumentContext(db, "projection-intervals", { asOf: 19 })?.verifiedSupport.map(
      (view) => view.ref,
    ),
  ).toEqual(["wiki:intervals#claim:parent"]);
});

it("applies claim validity before the bounded verified support selection", () => {
  page(
    "bounded-time",
    Array.from(
      { length: 17 },
      (_, index) => `<claim id="t${index}" refs="source:evidence">Opening period ${index}.</claim>`,
    ).join("\n"),
  );
  db.prepare(
    "UPDATE knowledge_claims SET verification='verified',verifier=?,valid_until=CASE WHEN id!='t16' THEN 100 END",
  ).run(CONTEXTUAL_VERIFIER);
  expect(
    readKnowledgeDocumentContext(db, "projection-bounded-time", { now: 100 })?.verifiedSupport.map(
      (item) => item.ref,
    ),
  ).toEqual(["wiki:bounded-time#claim:t16"]);
});

it.each([
  ["enabled", true],
  ["disabled", true],
  ["removed", true],
  ["enabled", false],
  ["disabled", false],
  ["removed", false],
] as const)(
  "revalidates task citations alongside ordinary chat (tasks=%s, follow-up=%s)",
  async (mode, historical) => {
    vi.stubEnv("OMNESIS_EXPERIMENTAL", "1");
    setLabFlag(db, "tasks", true);
    projectedLoop("star-chart", ["evidence"], true);
    document("transcript", "omnesis-chat", "Bring the laminated chart.");
    const docs = createGatewayDocumentPort(db);
    const id = "projection-star-chart";
    const task = await docs.fetch(id);
    expect(task?.document).toHaveProperty("knowledgeContext");
    const tools = buildBuiltinTools({
      experimental: true,
      checkOwnerQuotes: () => true,
      ports: {
        document: docs,
        search: createGatewaySearchPort(
          {} as Parameters<typeof createGatewaySearchPort>[0],
          undefined,
          db,
        ),
      },
    });
    const read = tools.find((t) => t.name === "fetch_many")!;
    const cite = tools.find((t) => t.name === "annotate_many")!;
    const publication: NonNullable<ToolContext["citationPublication"]> = {};
    const scope: ToolContext = {
      ...context,
      caller: { kind: "operator" },
      ...(historical ? { priorRecallIds: new Set([id, "transcript"]) } : {}),
      citationPublication: publication,
    };
    const fetched = await read.invoke(
      { documents: [{ documentId: id }, { documentId: "transcript" }] },
      scope,
    );
    expect(fetched).toMatchObject({ items: [{ kind: "document" }, { kind: "document" }] });
    const result = await cite.invoke(
      {
        annotations: [
          { documentId: id, quote: "Prepare observatory visit" },
          { documentId: "transcript", quote: "Bring the laminated chart." },
        ],
      },
      scope,
    );
    const ok = { kind: "annotate.recorded" };
    expect(result).toMatchObject({ items: [ok, ok] });
    if (mode === "disabled") setLabFlag(db, "tasks", false);
    if (mode === "removed") db.prepare("DELETE FROM documents WHERE id=?").run(id);
    if (mode !== "enabled") expect(await docs.fetch(id)).toBeNull();
    publication.check?.();
    expect(result).toMatchObject({
      items: [mode === "enabled" ? ok : { kind: "error", code: "citation_read_required" }, ok],
    });
  },
);
