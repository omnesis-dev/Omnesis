// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { describe, test, expect, beforeEach, afterEach, vi } from "vitest";
import { CitationReads, UnsupportedSearchFilterError, type ToolContext } from "@omnesis/agent";
import { createAnnotateManyTool } from "@omnesis/agent/src/tools/annotate-many.js";
import { createAnnotateTool } from "@omnesis/agent/src/tools/annotate.js";
import { createFetchManyTool } from "@omnesis/agent/src/tools/fetch-many.js";
import { CAPTION_LABEL } from "@omnesis/types";
import { saveKnowledgeNode } from "../brain/knowledge/storage.js";
import { relatedOriginals } from "../brain/knowledge/related-originals.js";
import { prepareKnowledgeCues, publishKnowledgeCues } from "../brain/knowledge/cue-index.js";
import { setDocumentCaption } from "../data/document-captions.js";
import { setLabFlag } from "../lab/store.js";
import { LEDGER_PROFILE, publishProfile } from "../access/filter-test-utils.js";
import { createCorpusAuthorization } from "../access/corpus-authorization.js";

type Db = Database.Database;

import { getActivePriority, runWithPriority } from "../priority.js";
import { createFreshTestDatabase } from "../testing/fresh-database.js";
import { createDocAnnotation } from "../brain/storage/annotations.js";
import { createOpenLoop } from "../brain/storage/open-loops.js";
import { OMNESIS_CHAT_SOURCE_ID } from "../sources/omnesis-chat/ids.js";
import { recallTool } from "./knowledge-recall.js";
import { AgentService } from "./service.js";
import {
  createGatewayDocumentByUrlPort,
  createGatewayDocumentPort,
  createGatewaySearchPort,
  createGatewayTrailPort,
} from "./ports.js";
import type Database from "better-sqlite3";
import type { AnalyticsDb } from "../analytics-db.js";
import type { SearchPipeline } from "../search/pipeline.js";
import type { SearchResultItem } from "../search/types.js";

function restrictedAuthorization(mode: "allowlist" | "denylist", sourceIds: string[]) {
  return createCorpusAuthorization(
    {
      principalId: "principal-example",
      grantId: "grant-example",
      grantRevision: 1,
      credentialId: "credential-example",
      accessTokenId: "token-example",
    },
    [
      {
        capability: "direct",
        sourceMode: mode,
        sourceIds,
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
}

// A no-bound-rows analytics stub: these trail-budget tests don't exercise the
// bound-row surfacing (no analytics tables), so the resolver reports zero
// bindings and the walk runs exactly as the pure document graph.
const noAnalytics = {
  getBoundDocumentBindings: async () => new Map(),
  getRecordTableSchema: async () => null,
} as unknown as AnalyticsDb;

let tmpDir: string;
let db: Db;

beforeEach(() => {
  tmpDir = mkdtempSync(join(tmpdir(), "omnesis-ports-test-"));
  db = createFreshTestDatabase(join(tmpDir, "test.db"));
  for (const id of ["brain", "tasks", "watches", "imageUnderstanding"] as const)
    setLabFlag(db, id, true);
});

afterEach(() => {
  vi.unstubAllEnvs();
  db.close();
  rmSync(tmpDir, { recursive: true, force: true });
});

/** Insert a resolved document_links row (source → target). */
function seedLink(sourceDocId: string, linkType: string, targetDocId: string) {
  db.prepare(
    `INSERT INTO document_links
       (source_doc_id, link_type, raw_target, normalized_target, target_doc_id, resolved_at, created_at)
     VALUES (?, ?, ?, ?, ?, '2026-03-01', '2026-03-01')`,
  ).run(sourceDocId, linkType, targetDocId, targetDocId, targetDocId);
}

const LONG_DESCRIPTION = `A red kite ${"over a quiet harbour ".repeat(12)}at dusk.`;

function describePicture(documentId: string, text: string) {
  setDocumentCaption(db, {
    documentId,
    text,
    pictureEtag: '"a"',
    model: "vision-1",
    promptVersion: 1,
    createdAt: "2026-03-05T10:00:00.000Z",
  });
}

function insertDocument(args: {
  id: string;
  sourceId: string;
  title: string;
  content: string;
  mimeType?: string;
}) {
  db.prepare(
    "INSERT OR IGNORE INTO devices (id, name, kind, paired_at) VALUES ('00000000-0000-4000-8000-000000000001', 'Test device', 'desktop', 1)",
  ).run();
  db.prepare(
    `INSERT OR IGNORE INTO sources
       (id, type, account_id, device_id, created_at, updated_at)
     VALUES (?, ?, ?, '00000000-0000-4000-8000-000000000001', 1, 1)`,
  ).run(
    args.sourceId,
    args.sourceId.split(":", 1)[0],
    args.sourceId.includes(":") ? args.sourceId.slice(args.sourceId.indexOf(":") + 1) : "test",
  );
  const metadata = JSON.stringify({
    documentType: "file",
    ...(args.mimeType ? { extra: { mimeType: args.mimeType } } : {}),
  });
  db.prepare(
    `INSERT INTO documents
       (id, provider_id, source_id, external_id, title, content, content_hash,
        metadata, source_created_at, source_updated_at, ingested_at, updated_at)
     VALUES (?, 'test', ?, ?, ?, ?, 'hash-' || ?, ?, '2026-03-01', '2026-03-01', '2026-03-01', '2026-03-01')`,
  ).run(args.id, args.sourceId, args.id, args.title, args.content, args.id, metadata);
}

/** A document the gateway wrote itself: no `sources` row backs its source id. */
function insertGatewayAuthoredDocument(args: {
  id: string;
  sourceId: string;
  content: string;
  sourceUrl?: string;
}) {
  db.prepare(
    `INSERT INTO documents
       (id, provider_id, source_id, external_id, title, content, content_hash,
        metadata, source_created_at, source_updated_at, ingested_at, updated_at, source_url)
     VALUES (?, 'system', ?, ?, ?, ?, 'hash-' || ?, '{}', '2026-03-01', '2026-03-01', '2026-03-01', '2026-03-01', ?)`,
  ).run(args.id, args.sourceId, args.id, args.id, args.content, args.id, args.sourceUrl ?? null);
}

function seedMemoryDocument() {
  insertDocument({
    id: "doc-memory",
    sourceId: "files:test",
    title: "Project notes",
    content: "This is the draft project schedule.",
  });
  createDocAnnotation(
    db,
    {
      id: "annotation-memory",
      docId: "doc-memory",
      claimType: "status",
      claimText: "This schedule is a draft.",
      evidenceDocId: "doc-memory",
      evidenceQuote: "This is the draft project schedule.",
      confidence: 0.8,
      createdByRun: "interactive_session",
      claimBasis: "quoted",
    },
    3000,
  );
  createOpenLoop(
    db,
    {
      id: "loop-memory",
      title: "Review draft",
      confidence: 0.8,
      importance: 0.5,
      createdByRun: "run",
      docs: ["doc-memory"],
    },
    3000,
  );
}

describe("structural pointers for owner recall", () => {
  test("uses both directions, excludes generated and prose links and returns no body", () => {
    for (const id of ["message", "earlier", "latest", "external", "enclosure"]) {
      insertDocument({
        id,
        sourceId: "files:one",
        title: id + " heading",
        content: "not a delivered read",
      });
    }
    insertGatewayAuthoredDocument({
      id: "derived",
      sourceId: OMNESIS_CHAT_SOURCE_ID,
      content: "a conversation",
    });
    seedLink("message", "replies-to", "earlier");
    seedLink("latest", "succeeds", "message");
    seedLink("message", "part-of-thread", "earlier");
    seedLink("message", "references", "external");
    seedLink("message", "contains", "enclosure");
    seedLink("derived", "replies-to", "message");
    const hits = relatedOriginals(db, ["message", "message", "missing"]);
    expect(hits.map((h) => [h.edge, h.ref.documentId])).toEqual([
      ["replies-to", "earlier"],
      ["succeeds", "latest"],
      ["contains", "enclosure"],
    ]);
    expect(hits[0]!.ref).toEqual({
      documentId: "earlier",
      sourceId: "files:one",
      sourceType: "files",
      title: "earlier heading",
      ts: Date.parse("2026-03-01"),
      documentType: "file",
    });
    expect(relatedOriginals(db, ["derived"])).toEqual([]);
  });
  function citedTogether(supportLogic: "all" | "any" = "all") {
    for (const id of ["request", "confirmation", "condition", "elsewhere", "follow"])
      insertDocument({ id, sourceId: "files:" + id, title: id, content: "some original" });
    saveKnowledgeNode(
      db,
      {
        id: "plan",
        kind: "wiki",
        title: "Private summary",
        claims: [{ id: "main", supportLogic }],
        expectedRevision: 0,
        markdown:
          '<claim id="main" refs="source:request source:confirmation source:condition">Synthesized clause.</claim>\n<claim id="side" refs="source:elsewhere">Another clause.</claim>',
        inputVersions: {
          "source:request": "hash-request",
          "source:confirmation": "hash-confirmation",
          "source:condition": "hash-condition",
          "source:elsewhere": "hash-elsewhere",
        },
      },
      42,
    );
  }
  test.each(["all", "any"] as const)(
    "retains the %s condition even when a peer is already a structural lead",
    (logic) => {
      citedTogether(logic);
      seedLink("confirmation", "replies-to", "request");
      const links = relatedOriginals(db, ["request"]);
      expect(links.map((l) => l.edge)).toEqual(["replies-to", "co-support"]);
      const groups = links.flatMap((link) => link.joint ?? []).map((group) => group.slice().sort());
      expect(groups).toEqual(logic === "all" ? [["condition", "confirmation", "request"]] : []);
    },
  );

  test("uses a current claim to find its originals without exposing the wiki or its other claims", () => {
    citedTogether();
    const query = { question: "Synthesized clause", at: Date.parse("2026-04-01") };
    const related = () => relatedOriginals(db, [], query);
    expect(related()).toEqual([]);
    publishKnowledgeCues(db, prepareKnowledgeCues(db));
    const hits = related();
    expect(hits.map((x) => x.ref.documentId).sort()).toEqual([
      "condition",
      "confirmation",
      "request",
    ]);
    expect(hits.every((x) => x.edge === "claim")).toBe(true);
    expect(JSON.stringify(hits)).not.toMatch(/Synthesized|Private summary|some original|elsewhere/);
    expect(relatedOriginals(db, [])).toEqual([]);
    expect(relatedOriginals(db, [], { ...query, question: "Synthesized" })).toEqual([]);
    db.exec("UPDATE knowledge_nodes SET title='A replacement heading' WHERE id='plan'");
    expect(related()).toEqual([]);
    publishKnowledgeCues(db, prepareKnowledgeCues(db));
    expect(related()).toHaveLength(3);
    db.exec("UPDATE documents SET content_hash='changed' WHERE id='condition'");
    expect(related()).toEqual([]);
  });

  function independentClauses() {
    const ids = ["dispatch", "terms", "distractor"];
    for (const id of ids)
      insertDocument({ id, sourceId: "files:" + id, title: id, content: "Original " + id });
    saveKnowledgeNode(
      db,
      {
        id: "display",
        title: "Catalogue",
        kind: "wiki",
        expectedRevision: 0,
        markdown: [
          '<claim id="trip" refs="source:dispatch">The bronze weathervane leaves next week.</claim>',
          '<claim id="care" refs="source:terms">The bronze weathervane needs a sealed crate.</claim>',
          '<claim id="else" refs="source:distractor">A bronze plinth needs padding.</claim>',
        ].join("\n"),
        inputVersions: Object.fromEntries(ids.map((id) => ["source:" + id, "hash-" + id])),
      },
      42,
    );
  }
  test("connects a search result to a separately cited rule only in a survey", () => {
    independentClauses();
    const focus = { question: "Packing instructions", at: Date.parse("2026-03-12") };
    const leads = () => relatedOriginals(db, ["dispatch"], focus);
    expect(leads()).toEqual([]); // pending index
    publishKnowledgeCues(db, prepareKnowledgeCues(db));
    expect(relatedOriginals(db, ["dispatch"])).toEqual([]);
    expect(relatedOriginals(db, [], focus)).toEqual([]);
    expect(leads().map((hit) => [hit.edge, hit.ref.documentId])).toEqual([["claim", "terms"]]);
    expect(JSON.stringify(leads())).not.toMatch(
      /dispatch|Catalogue|weathervane|Original|distractor/,
    );
    db.exec("UPDATE knowledge_nodes SET title='Packing list' WHERE id='display'");
    expect(leads()).toEqual([]);
  });
  test.each([
    "UPDATE documents SET content_hash='changed' WHERE id='dispatch'",
    "UPDATE documents SET content_hash='changed' WHERE id='terms'",
    "UPDATE knowledge_claims SET verification='rejected' WHERE id='trip'",
    "UPDATE knowledge_claims SET verification='stale' WHERE id='care'",
    "INSERT INTO removed_sources(id,removed_at) VALUES('files:terms',1)",
    "INSERT INTO removed_sources(id,removed_at) VALUES('files:dispatch',1)",
    "UPDATE knowledge_nodes SET validity='stale' WHERE id='display'",
    "UPDATE knowledge_nodes SET fields_json='{\"withdrawn\":true}' WHERE id='display'",
  ])("withholds the survey bridge if either claim becomes ineligible on %s", (statement) => {
    independentClauses();
    publishKnowledgeCues(db, prepareKnowledgeCues(db));
    const leads = () =>
      relatedOriginals(db, ["dispatch"], { question: "Packing instructions", at: 42 });
    expect(leads()).toHaveLength(1);
    db.exec(statement);
    expect(leads()).toEqual([]);
  });

  test("reserves the fifth neighbor only for completing an entire current claim", () => {
    const peers = ["peer1", "peer2", "peer3", "peer4", "peer5"];
    const ids = ["seed", ...peers];
    for (const id of [...ids, "distractor"])
      insertDocument({ id, sourceId: "files:" + id, title: id, content: "Evidence" });
    saveKnowledgeNode(
      db,
      {
        id: "group",
        kind: "wiki",
        title: "Installation",
        expectedRevision: 0,
        markdown:
          '<claim id="parts" refs="' +
          ids.map((id) => "source:" + id).join(" ") +
          '">Requires these parts.</claim>',
        inputVersions: Object.fromEntries(ids.map((id) => ["source:" + id, "hash-" + id])),
        claims: [{ id: "parts", supportLogic: "all" }],
      },
      42,
    );
    const links = relatedOriginals(db, ["seed"]);
    expect(links.map((l) => l.ref.documentId).sort()).toEqual(peers);
    expect(links.flatMap((l) => l.joint ?? []).map((group) => group.slice().sort())).toEqual([
      ids.slice().sort(),
    ]);
    seedLink("seed", "replies-to", "distractor");
    expect(relatedOriginals(db, ["seed"]).map((l) => l.ref.documentId)).toEqual(["distractor"]);
  });
  test("uses one current clause to find originals across sources without returning page text, sibling claims or deeper hops", () => {
    citedTogether();
    seedLink("confirmation", "replies-to", "follow");
    const links = relatedOriginals(db, ["request"]);
    expect(links.map((l) => [l.edge, l.ref.documentId])).toEqual([
      ["co-support", "condition"],
      ["co-support", "confirmation"],
    ]);
    expect(JSON.stringify(links)).not.toMatch(
      /Private summary|Synthesized|some original|elsewhere|follow/,
    );
    expect(relatedOriginals(db, ["confirmation"])[0]?.ref.documentId).toBe("follow");
  });
  test.each([
    "UPDATE knowledge_nodes SET validity='stale'",
    "UPDATE knowledge_nodes SET fields_json='{\"withdrawn\":true}'",
    "UPDATE knowledge_claims SET verification='rejected'",
    "UPDATE knowledge_claims SET verification='stale'",
    "UPDATE documents SET content_hash='changed' WHERE id='condition'",
    "INSERT INTO removed_sources(id,removed_at) VALUES('files:confirmation',1)",
    "UPDATE documents SET metadata='{\"documentType\":\"knowledge\"}',source_id='brain-knowledge' WHERE id='confirmation'",
  ])("suppresses the entire co-support path on %s", (statement) => {
    citedTogether();
    expect(relatedOriginals(db, ["request"])).toHaveLength(2);
    db.exec(statement);
    expect(relatedOriginals(db, ["request"])).toEqual([]);
  });
  test("bounds popular threads by edge window, seed count and remaining space", () => {
    const add = (id: string) =>
      insertDocument({ id, sourceId: "files:one", title: id, content: "Draft" });
    for (const id of ["topic", "update", "other", "sibling"]) add(id);
    seedLink("topic", "replies-to", "update");
    seedLink("sibling", "replies-to", "other");
    for (let i = 0; i < 12; i++) {
      add("r" + i);
      seedLink("r" + i, "part-of-thread", "topic");
    }
    expect(
      relatedOriginals(db, ["topic", "missing", "absent", "other"]).map((h) => h.ref.documentId),
    ).toEqual(["update", "r10", "r11", "r8"]);
  });
});
describe("maintained knowledge read boundary", () => {
  test("reads the original source's update time separately from local writes and scheduled events", async () => {
    const id = "scene-card";
    insertDocument({
      id,
      sourceId: "files:scene",
      title: "Sound check",
      content: "Replace the broken stand.",
    });
    const created = "2026-06-16T12:30:00.000Z",
      edited = "2026-06-17T01:18:00+05:30",
      updated = "2026-06-19T15:30:07.000Z",
      start = "2026-06-25T20:00:00.000Z";
    db.prepare(
      "UPDATE documents SET metadata=?, source_created_at=?, source_updated_at=?, updated_at=? WHERE id=?",
    ).run(
      JSON.stringify({ documentType: "event", extra: { start } }),
      created,
      edited,
      updated,
      id,
    );
    const docs = createGatewayDocumentPort(db);
    const original = await docs.fetch(id, { originalsOnly: true });
    expect(original?.ref).toMatchObject({ ts: Date.parse(created), eventAt: Date.parse(start) });
    expect(original?.document).toMatchObject({
      sourceCreatedAt: created,
      sourceUpdatedAt: edited,
      updatedAt: updated,
      metadata: { documentType: "event", extra: { start } },
    });
    const ordinary = await docs.fetch(id);
    expect(ordinary?.document).toMatchObject({ sourceUpdatedAt: edited });
    expect(ordinary?.readSnapshot).toEqual(original?.readSnapshot);
    const advance = db.prepare("UPDATE documents SET source_updated_at=? WHERE id=?");
    advance.run("2026-06-17T02:00:00.000Z", id);
    const changed = await docs.fetch(id, { originalsOnly: true });
    expect(changed?.readSnapshot?.version).not.toBe(original?.readSnapshot?.version);
    expect(changed?.document).toMatchObject({ sourceUpdatedAt: "2026-06-17T02:00:00.000Z" });
    for (const time of [
      "2026-06-17T02:00:00+0545",
      "2026-06-17T02:00Z",
      "2026-06-17T02:00:00,007Z",
    ]) {
      advance.run(time, id);
      expect((await docs.fetch(id))?.document).toMatchObject({ sourceUpdatedAt: time });
    }
    for (const invalid of [
      "",
      "unknown",
      "2026-06-17",
      "2026-02-31T07:33:11Z",
      "2026-06-17T02:00:00+22:00",
      "2026-06-17T02:00:00.1234567890Z",
      "2026-06-17T02:00:00.000Z" + " ".repeat(5000),
    ]) {
      advance.run(invalid, id);
      const missing = await docs.fetch(id, { originalsOnly: true });
      expect(missing?.document).not.toHaveProperty("sourceUpdatedAt");
      expect(missing?.document).toMatchObject({ updatedAt: updated });
    }
  });

  function seed() {
    seedMemoryDocument();
    insertGatewayAuthoredDocument({
      id: "wiki-mirror",
      sourceId: "brain-knowledge",
      content: "Derived plan",
      sourceUrl: "https://example.org/wiki",
    });
    insertGatewayAuthoredDocument({
      id: "loop-mirror",
      sourceId: "open-loops",
      content: "Tracked plan",
    });
    seedLink("doc-memory", "references", "wiki-mirror");
    seedLink("doc-memory", "references", "loop-mirror");
  }

  test("screens generated copies before a bounded original search and avoids unused graph and memory overlays", async () => {
    vi.stubEnv("OMNESIS_EXPERIMENTAL", "1");
    try {
      seed();
      insertGatewayAuthoredDocument({
        id: "draft",
        sourceId: OMNESIS_CHAT_SOURCE_ID,
        content: "draft",
      });
      const copies = Array.from({ length: 24 }, (_, i) => ({
        documentId: i % 2 ? "wiki-mirror" : "draft",
        sourceId: i % 2 ? "brain-knowledge" : OMNESIS_CHAT_SOURCE_ID,
      }));
      const search = vi.fn(
        async ({ limit }: { limit: number }, grant?: { sourceIds: string[] }) => ({
          timing: { totalMs: 1 },
          results: [...copies, { documentId: "doc-memory", sourceId: "files:test" }]
            .filter((row) => !grant || grant.sourceIds.includes(row.sourceId))
            .slice(0, limit)
            .map((row) => ({
              ...row,
              documentType: "file",
              title: "Draft",
              chunkText: "Draft",
              refCount: 2,
              score: 1,
            })),
        }),
      );
      const port = createGatewaySearchPort({ search } as unknown as SearchPipeline, undefined, db);
      const result = await port.search({ query: "Draft", limit: 16, originalsOnly: true });
      expect(result.results.map((r) => r.documentId)).toEqual(["doc-memory"]);
      expect(search).toHaveBeenCalledWith(
        expect.objectContaining({ cognitiveProjection: false }),
        expect.objectContaining({ sourceIds: ["files:test"] }),
        expect.objectContaining({ agentContext: false }),
      );
      const row = result.results[0]!;
      for (const key of [
        "refCount",
        "annotations",
        "openLoops",
        "temporalAnnotations",
        "breadcrumb",
        "provenance",
      ])
        expect(row).not.toHaveProperty(key);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  test.each([true, false])(
    "automatic recall fences oversized originals until explicit recovery with includeLeads=%s",
    async (includeLeads) => {
      const sourceId = "files:test";
      insertDocument({
        id: "broadside",
        sourceId,
        title: "Wayside fair",
        content: "ë".repeat(90_000),
      });
      insertDocument({
        id: "guide",
        sourceId,
        title: "Wayside fair guide",
        content: "Open at noon.",
      });
      const search = async () => ({
        timing: { totalMs: 1 },
        results: ["broadside", "guide"].map((documentId) => ({
          documentId,
          sourceId,
          title: "Wayside fair",
          score: 1,
        })),
      });
      const port = createGatewaySearchPort({ search } as unknown as SearchPipeline, undefined, db);
      const docs = createGatewayDocumentPort(db);
      const reads = new CitationReads();
      const batch = createFetchManyTool({ port: docs, citationReads: reads });
      const turn = {
        sessionId: "session",
        messageId: "turn",
        caller: { kind: "operator" as const },
      };
      const result = await recallTool(port, batch, () => true, undefined, Date.now, reads).invoke(
        { question: "Wayside fair", includeLeads },
        turn,
      );
      if (result.kind !== "document.batch") throw Error("Expected a batch");
      expect(result.items).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            kind: "error",
            message: expect.stringContaining("fetch_many"),
            retryDocumentId: "broadside",
          }),
          expect.objectContaining({
            kind: "document",
            ref: expect.objectContaining({ documentId: "guide" }),
          }),
        ]),
      );
      expect(reads.snapshot(turn).map((r) => r.documentId)).toEqual(["guide"]);
      expect(reads.requiresRead(turn, "broadside")).toBe(true);
      const annotate = createAnnotateTool({
        port: docs,
        citationReads: reads,
        checkOwnerQuotes: () => true,
      });
      expect(
        await annotate.invoke({ documentId: "broadside", note: "Opening time" }, turn),
      ).toMatchObject({ kind: "error", code: "citation_read_required" });
      const retry = await batch.invoke(
        { documents: [{ documentId: "broadside", maxContentChars: 512 }] },
        turn,
      );
      expect(retry).toMatchObject({
        kind: "document.batch",
        items: [{ kind: "document", document: { content: "ë".repeat(512) } }],
      });
      expect(reads.snapshot(turn)).toContainEqual(
        expect.objectContaining({ documentId: "broadside", full: false }),
      );
    },
  );

  function seedPalette() {
    insertGatewayAuthoredDocument({
      id: "interview",
      sourceId: OMNESIS_CHAT_SOURCE_ID,
      content: "I chose indigo.",
    });
    insertDocument({
      id: "swatch",
      sourceId: "files:studio",
      title: "Palette",
      content: "The indigo sample arrived.",
    });
  }

  test("withholds a first-turn explicit read changed while a search-only sibling resolves", async () => {
    seedPalette();
    const port = createGatewayDocumentPort(db);
    const search = createGatewaySearchPort({} as SearchPipeline, undefined, db);
    const citationReads = new CitationReads();
    const turn = {
      sessionId: "palette",
      messageId: "first",
      caller: { kind: "operator" as const },
    };
    const read = createFetchManyTool({ port, citationReads });
    const documents = [{ documentId: "interview" }];
    expect(await read.invoke({ documents }, turn)).toMatchObject({ items: [{ kind: "document" }] });
    const cite = createAnnotateManyTool({
      port: {
        async fetch(id, options) {
          if (id === "swatch") {
            await new Promise<void>((resolve) => setImmediate(resolve));
            db.exec(
              "UPDATE documents SET content='I chose red.',content_hash='v2' WHERE id='interview'",
            );
          }
          return port.fetch(id, options);
        },
      },
      citationReads,
      checkOwnerQuotes: () => true,
      originalsCurrent: search.originalsCurrent,
    });
    const annotations = [
      { documentId: "interview", quote: "I chose indigo." },
      { documentId: "swatch", quote: "The indigo sample arrived." },
    ];
    const result = await cite.invoke({ annotations }, turn);
    expect(result).toMatchObject({
      items: [{ code: "citation_read_required" }, { kind: "annotate.recorded" }],
    });
    expect(JSON.stringify(result)).not.toContain("I chose indigo.");
    expect(citationReads.snapshot(turn).map((r) => r.documentId)).toEqual(["interview"]);
    expect(search.originalSnapshot?.(["interview"])).toBeNull();
    await read.invoke({ documents }, turn);
    expect(
      await cite.invoke(
        { annotations: [{ documentId: "interview", quote: "I chose red." }] },
        turn,
      ),
    ).toMatchObject({
      items: [{ kind: "annotate.recorded" }],
    });
  });

  test.each([
    "enabled",
    "disabled",
    "changed",
    "removed",
    "opt-out",
    "recalled",
    "new-survey",
  ] as const)(
    "explicit follow-up reads can cite chat from a mixed opening without admitting it as a new original (%s)",
    async (mode) => {
      seedPalette();
      const reads = new CitationReads();
      const docs = createGatewayDocumentPort(db);
      const search = createGatewaySearchPort({} as SearchPipeline, undefined, db);
      expect(search.originalSnapshot?.(["interview"])).toBeNull();
      const turn = {
        sessionId: "palette",
        messageId: "follow-up",
        caller: { kind: "operator" as const },
        priorRecallIds: new Set(["swatch", "interview"]),
      };
      if (mode === "recalled") expect(reads.requireSurveyReads(turn, ["interview"])).toBe(true);
      const fetch = createFetchManyTool({ port: docs, citationReads: reads });
      const documents = [{ documentId: "interview" }, { documentId: "swatch" }];
      const fetched = await fetch.invoke({ documents }, turn);
      expect(fetched).toMatchObject({ items: [{ kind: "document" }, { kind: "document" }] });
      let enabled = mode !== "disabled";
      const cite = createAnnotateManyTool({
        port: docs,
        citationReads: reads,
        checkOwnerQuotes: () => enabled,
        originalsCurrent: search.originalsCurrent,
      });
      const publication: { check?: () => void } = {};
      const result = await cite.invoke(
        {
          annotations: [
            { documentId: "interview", quote: "I chose indigo." },
            { documentId: "swatch", quote: "The indigo sample arrived." },
          ],
        },
        { ...turn, citationPublication: publication },
      );
      if (mode === "changed")
        db.prepare("UPDATE documents SET content_hash='edited' WHERE id='interview'").run();
      if (mode === "removed")
        db.prepare("INSERT INTO removed_sources(id,removed_at) VALUES(?,1)").run(
          OMNESIS_CHAT_SOURCE_ID,
        );
      if (mode === "new-survey") expect(reads.requireSurveyReads(turn, ["interview"])).toBe(true);
      if (mode === "opt-out") enabled = false;
      publication.check?.();
      const ok = { kind: "annotate.recorded" };
      const error = { kind: "error", code: "citation_read_required" };
      expect(result).toMatchObject({
        items: [
          mode === "enabled" || mode === "disabled" ? ok : error,
          mode === "opt-out" ? error : ok,
        ],
      });
      expect(search.originalSnapshot?.(["interview"])).toBeNull();
    },
  );

  test("original reads omit memory overlays, preserve citation versions and reject removed sources before cleanup", async () => {
    seed();
    insertDocument({ id: "peer", sourceId: "files:other", title: "Update", content: "corrected" });
    seedLink("peer", "replies-to", "doc-memory");
    const docs = createGatewayDocumentPort(db);
    const current = await docs.fetch("doc-memory");
    const original = await docs.fetch("doc-memory", { originalsOnly: true });
    expect(current?.ref.annotations?.length).toBeGreaterThan(0);
    expect(original?.readSnapshot).toEqual(current?.readSnapshot);
    expect(original?.ref).not.toHaveProperty("annotations");
    expect(original?.ref).not.toHaveProperty("snippet");
    expect(original?.document).not.toHaveProperty("knowledgeContext");
    expect(await docs.fetch("wiki-mirror", { originalsOnly: true })).toBeNull();
    const search = vi.fn(async () => ({
      timing: { totalMs: 1 },
      results: [
        {
          documentId: "doc-memory",
          sourceId: "files:test",
          score: 1,
          title: "Workshop",
          chunkText: "draft",
        },
      ],
    }));
    const port = createGatewaySearchPort({ search } as unknown as SearchPipeline, undefined, db);
    expect(port.originalSnapshot?.(["doc-memory"])).toBeTruthy();
    const peer = {
      documentId: "peer",
      sourceId: "files:other",
      revision: port.originalRevision?.("peer") ?? undefined,
    };
    const originals = [
      {
        documentId: "doc-memory",
        sourceId: "files:test",
        revision: original?.readSnapshot?.sourceRevision,
      },
      peer,
    ];
    expect(port.originalsCurrent?.(originals)).toBe(true);
    expect(port.originalsCurrent?.([{ ...peer, revision: undefined }])).toBe(false);
    expect(port.originalsCurrent?.([{ ...peer, sourceId: "files:prior" }])).toBe(false);
    db.prepare(
      "INSERT OR REPLACE INTO knowledge_source_revisions(document_id,content_hash,generation,deleted,updated_at) VALUES('peer','v',7,0,1)",
    ).run();
    expect(port.originalsCurrent?.(originals)).toBe(false);
    peer.revision = port.originalRevision?.("peer") ?? undefined;
    expect(port.originalsCurrent?.(originals)).toBe(true);
    expect(relatedOriginals(db, ["peer"])).toHaveLength(1);
    db.prepare("INSERT INTO removed_sources(id,removed_at) VALUES(?,1)").run("files:test");
    expect(relatedOriginals(db, ["peer"])).toEqual([]);
    expect(port.originalSnapshot?.(["peer", "doc-memory"])).toBeNull();
    expect(port.originalsCurrent?.(originals)).toBe(false);
    expect((await port.search({ query: "draft", originalsOnly: true })).results).toEqual([]);
    expect(await docs.fetch("doc-memory", { originalsOnly: true })).toBeNull();
    db.prepare(
      "INSERT OR REPLACE INTO knowledge_source_revisions(document_id,content_hash,deleted,updated_at) VALUES('peer','v',1,1)",
    ).run();
    expect(await docs.fetch("peer", { originalsOnly: true })).toBeNull();
  });
  test("repeated 16-hit original checks reject oversized fields before parsing metadata or slicing titles", () => {
    const large = "é".repeat(128 * 1024);
    const padding = JSON.stringify({ padding: large, documentType: "file" });
    const hit = (documentId: string) => ({
      documentId,
      sourceId: "files:test",
      sourceType: "files",
      snippet: "Draft",
    });
    const update = db.prepare("UPDATE documents SET metadata=? WHERE id=?");
    const hits = Array.from({ length: 16 }, (_, i) => {
      const id = "large-" + i;
      insertDocument({
        id,
        sourceId: "files:test",
        title: i % 2 ? large : "Draft",
        content: "Draft",
      });
      if (i % 2 === 0) update.run(padding, id);
      return hit(id);
    });
    insertDocument({ id: "small", sourceId: "files:test", title: "Draft", content: "Draft" });
    const port = createGatewaySearchPort({} as SearchPipeline, undefined, db);
    // Count expensive operations on this test connection. Leave octet_length
    // native so SQLite can use record headers even for overflow values.
    const calls = { validate: 0, extract: 0, slice: 0 };
    db.function("json_valid", { deterministic: true }, (_value: unknown) => {
      calls.validate++;
      return 1;
    });
    db.function("json_extract", { deterministic: true }, (_value: unknown, _path: unknown) => {
      calls.extract++;
      return "file";
    });
    db.function(
      "substr",
      { deterministic: true },
      (_value: unknown, _start: unknown, _length: unknown) => {
        calls.slice++;
        return "Draft";
      },
    );
    const ids = hits.map((h) => h.documentId);
    for (let i = 0; i < 10; i++) {
      expect(port.originalSnapshot?.(ids)).toBeNull();
      expect(port.originalPreviews?.(hits)).toBeNull();
    }
    expect(calls).toEqual({ validate: 0, extract: 0, slice: 0 });
    // A repeated ID keeps its place in the fingerprint. The next delivery
    // fence must read it anew, once for the entire preview.
    const snapshot = port.originalSnapshot?.(ids.map(() => "small"));
    expect(JSON.parse(snapshot!)).toHaveLength(16);
    expect(calls).toEqual({ validate: 1, extract: 1, slice: 1 });
    expect(port.originalPreviews?.([hit("small")])?.[0]?.snippet).toBe("Draft");
    expect(calls).toEqual({ validate: 2, extract: 2, slice: 2 });
  });

  test("original filters use UTF-8 byte limits and recheck edits while ordinary reads remain available", async () => {
    const title = "🟡".repeat(1024);
    const sourceId = "files:test";
    const id = "record";
    insertDocument({ id, sourceId, title, content: "Draft" });
    insertDocument({ id: "peer", sourceId, title: "Peer", content: "Reply" });
    seedLink("peer", "replies-to", id);
    const hit = { documentId: id, sourceId, sourceType: "files", title: "Old title", score: 1 };
    const search = async () => ({ timing: { totalMs: 1 }, results: [hit] });
    const port = createGatewaySearchPort({ search } as unknown as SearchPipeline, undefined, db);
    const docs = createGatewayDocumentPort(db);
    const edit = db.prepare("UPDATE documents SET title=?,metadata=? WHERE id=?");
    const metadata = (suffix: string) => JSON.stringify({ padding: suffix, documentType: "file" });
    const padding = "x".repeat(16 * 1024 - Buffer.byteLength(metadata("")));
    edit.run(title, metadata(padding), id);
    expect(port.originalPreviews?.([hit])?.[0]?.title).toBe("🟡".repeat(128));
    expect(relatedOriginals(db, ["peer"])).toHaveLength(1);
    for (const [name, extra] of [
      [title + "!", ""],
      ["Draft", padding.slice(1) + "é"],
    ] as const) {
      edit.run(name, metadata(extra), id);
      expect(port.originalSnapshot?.([id])).toBeNull();
      expect(port.originalPreviews?.([hit])).toBeNull();
      expect((await port.search({ query: "Draft", originalsOnly: true })).results).toEqual([]);
      expect(relatedOriginals(db, ["peer"])).toEqual([]);
      expect(await docs.fetch(id, { originalsOnly: true })).toBeNull();
      expect((await docs.fetch(id))?.ref.title).toBe(name);
    }
    edit.run("Updated", metadata(""), id);
    expect(port.originalPreviews?.([hit])?.[0]?.title).toBe("Updated");
  });

  test("a stale search hit cannot carry an original across a source boundary", async () => {
    insertDocument({ id: "old", sourceId: "files:old", title: "Old", content: "Draft" });
    insertDocument({ id: "moved", sourceId: "files:new", title: "Moved", content: "Draft" });
    const search = async () => ({
      timing: { totalMs: 1 },
      results: ["old", "moved"].map((documentId) => ({
        documentId,
        sourceId: "files:old",
        title: "Draft",
        score: 1,
      })),
    });
    const port = createGatewaySearchPort(
      { search } as unknown as SearchPipeline,
      undefined,
      db,
      restrictedAuthorization("allowlist", ["files:old"]),
    );
    const found = await port.search({ query: "Draft", originalsOnly: true });
    expect(found.results.map((hit) => hit.documentId)).toEqual(["old"]);
  });

  test("original search cannot widen a source grant even when no sources remain", async () => {
    seed();
    const search = vi.fn(async () => ({ timing: { totalMs: 1 }, results: [] }));
    const port = createGatewaySearchPort(
      { search } as unknown as SearchPipeline,
      undefined,
      db,
      restrictedAuthorization("allowlist", ["brain-knowledge"]),
    );
    expect(port.originalPreviews).toBeUndefined();
    await port.search({ query: "Draft", originalsOnly: true });
    expect(search).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ sourceIds: ["\u0000omnesis:no-authorized-source"] }),
      expect.anything(),
    );
  });

  test("surveys expose only live titles, dates and passages even when the index lags an edit", async () => {
    const passage = "The revised meeting is in the auditorium.";
    for (const [id, content] of [
      ["changed", "New meeting details."],
      ["match", "Earlier unrelated text. " + passage],
      ["large", "x".repeat(18000) + passage],
      ["linked", "A structural link carries no excerpt."],
      ["condition", "A reply requires a separate approval."],
    ] as const)
      insertDocument({ id, sourceId: "files:test", title: "Current " + id, content });
    const search = vi.fn(async () => ({
      timing: { totalMs: 1 },
      results: ["changed", "match", "large"].map((documentId) => ({
        documentId,
        sourceId: "files:test",
        sourceCreatedAt: "2021-01-01",
        documentType: "old-type",
        title: "Outdated",
        chunkText: documentId === "changed" ? "Outdated details." : passage,
        score: 1,
      })),
    }));
    const port = createGatewaySearchPort({ search } as unknown as SearchPipeline, undefined, db);
    const fetch = vi.fn();
    const tool = recallTool(
      port,
      { name: "fetch_many", description: "", schema: {} as never, invoke: fetch },
      () => true,
      async () => [
        {
          edge: "claim",
          ref: {
            documentId: "condition",
            sourceId: "sample:previous",
            sourceType: "sample",
            title: "Outdated",
          },
        },
        {
          from: "changed",
          edge: "replies-to",
          ref: {
            documentId: "linked",
            sourceId: "sample:previous",
            sourceType: "sample",
            title: "Outdated",
          },
        },
      ],
      Date.now,
      new CitationReads(),
    );
    const result = await tool.invoke(
      { question: "meeting", survey: true },
      { sessionId: "session", messageId: "turn", caller: { kind: "operator" } },
    );
    if (result.kind !== "search.results") throw Error("missing survey");
    expect(result.results).toHaveLength(5);
    const hits = new Map(result.results.map((hit) => [hit.documentId, hit]));
    for (const [id, hit] of hits) {
      expect(hit).toMatchObject({
        title: "Current " + id,
        sourceId: "files:test",
        sourceType: "files",
        documentType: "file",
        ts: Date.parse("2026-03-01"),
      });
    }
    expect(hits.get("changed")?.snippet).toBe("New meeting details.");
    expect(hits.get("match")?.snippet).toBe(passage);
    expect(hits.get("large")?.snippet).toBeUndefined();
    expect(hits.get("linked")?.snippet).toBeUndefined();
    expect(hits.get("condition")?.snippet).toBe("A reply requires a separate approval.");
    expect(JSON.stringify(result)).not.toContain("Outdated");
    expect(JSON.stringify(result)).not.toContain("sample:previous");
    expect(fetch).not.toHaveBeenCalled();
    db.prepare("INSERT INTO removed_sources(id,removed_at) VALUES(?,1)").run("files:test");
    expect(port.originalPreviews?.(result.results)).toBeNull();
  });

  test.each(["off", "checking"] as const)(
    "search excludes projections before ranking and withholds loop overlays (%s)",
    async (mode) => {
      vi.stubEnv("OMNESIS_EXPERIMENTAL", "1");
      try {
        seed();
        const search = vi.fn(async () => ({
          timing: { totalMs: 1 },
          results: [
            {
              documentId: "doc-memory",
              sourceId: "files:test",
              documentType: "file",
              title: "Project notes",
              chunkText: "Draft",
              score: 1,
            },
            {
              documentId: "wiki-mirror",
              sourceId: "brain-knowledge",
              documentType: "knowledge",
              title: "Derived plan",
              chunkText: "Plan",
              score: 1,
            },
          ],
        }));
        const result = await createGatewaySearchPort(
          { search } as unknown as SearchPipeline,
          undefined,
          db,
          undefined,
          mode === "checking",
        ).search({ query: "project", omitKnowledge: mode === "checking" });
        expect(search).toHaveBeenCalledWith(
          expect.objectContaining({ cognitiveProjection: false }),
          expect.objectContaining({ sourceIds: ["files:test"] }),
          expect.anything(),
        );
        expect(result.results.map((item) => item.documentId)).toEqual(["doc-memory"]);
        expect(result.results[0]?.openLoops).toBeUndefined();
        expect(result.results[0]?.annotations).toHaveLength(1);
        expect(result.results[0]?.breadcrumb).toBeUndefined();
      } finally {
        vi.unstubAllEnvs();
      }
    },
  );

  test("blocks loop documents, URL lookup and graph seeds while preserving source reads", async () => {
    seed();
    const docs = createGatewayDocumentPort(db, undefined, { knowledgeReads: false });
    expect(await docs.fetch("loop-mirror")).toBeNull();
    const source = await docs.fetch("doc-memory", { includeNeighbors: true });
    expect(source).toMatchObject({
      document: { content: expect.stringContaining("draft project schedule") },
    });
    expect(source?.neighbors).toBeUndefined();
    const urls = createGatewayDocumentByUrlPort(db, undefined, undefined, false);
    expect((await urls.lookup("https://example.org/wiki")).ref).toBeUndefined();
    const trail = createGatewayTrailPort(db, noAnalytics, { knowledgeReads: false });
    await expect(trail.build(["loop-mirror"])).rejects.toThrow(
      "Maintained knowledge reads are disabled",
    );
    const result = await trail.build(["doc-memory"]);
    expect(JSON.stringify(result)).not.toContain("wiki-mirror");
    expect(JSON.stringify(result)).not.toContain("loop-mirror");
  });
});

describe("createGatewayDocumentPort.fetch", () => {
  test.each([
    [
      "a timed event",
      "event",
      { start: "2027-03-12T10:00:00+01:00" },
      Date.parse("2027-03-12T09:00:00Z"),
    ],
    ["an all-day event", "event", { start: "2027-03-12" }, null],
    [
      "an all-day event stored as midnight",
      "event",
      { start: "2027-03-12T00:00:00.000Z", allDay: true },
      null,
    ],
    ["a repeating event", "event", { start: "2027-03-12T10:00:00Z", recurrence: "weekly" }, null],
    ["an event with no recorded start", "event", {}, undefined],
    ["any other document", "note", { start: "2027-03-12T10:00:00Z" }, undefined],
  ])("says when %s takes place", async (_name, documentType, extra, eventAt) => {
    insertDocument({
      id: "invented-doc",
      sourceId: "files:test",
      title: "Invented",
      content: "Body",
    });
    db.prepare("UPDATE documents SET metadata = ? WHERE id = ?").run(
      JSON.stringify({ documentType, extra }),
      "invented-doc",
    );
    const fetched = await createGatewayDocumentPort(db).fetch("invented-doc");
    expect(fetched?.ref.eventAt).toBe(eventAt);
  });

  test("serves a picture's description beside its text, not as a change of the document", async () => {
    vi.stubEnv("OMNESIS_EXPERIMENTAL", "1");
    insertDocument({
      id: "invented-photo",
      sourceId: "files:test",
      title: "harbour.png",
      content: "harbour.png",
    });
    const port = createGatewayDocumentPort(db);
    const before = await port.fetch("invented-photo");
    expect(before?.document).not.toHaveProperty("caption");
    describePicture("invented-photo", "A red kite over a harbour.");
    const after = await port.fetch("invented-photo");
    expect(after?.document).toMatchObject({
      content: "harbour.png",
      caption: {
        text: "A red kite over a harbour.",
        model: "vision-1",
        createdAt: "2026-03-05T10:00:00.000Z",
      },
    });
    expect(after?.readSnapshot?.version).toBe(before?.readSnapshot?.version);
    const automatic = await port.fetch("invented-photo", { originalsOnly: true });
    expect(automatic?.document).toMatchObject({ content: "harbour.png" });
    expect(automatic?.document).not.toHaveProperty("caption");
    expect(automatic?.readSnapshot?.version).toBe(after?.readSnapshot?.version);
  });

  function devicePhoto() {
    vi.stubEnv("OMNESIS_EXPERIMENTAL", "1");
    publishProfile(db, "camera", 1, {
      ...LEDGER_PROFILE,
      deviceCaption: { linePrefix: "Phone says: " },
    });
    const photo = {
      id: "coast-photo",
      sourceId: "camera:test",
      title: "Coast",
      content: "Phone says: cliff\nDistant sail",
    };
    insertDocument(photo);
    return photo;
  }

  test.each(["appears", "disappears", "enabled", "disabled"])(
    "withdraws delayed reads and citations when picture visibility changes (%s)",
    async (change) => {
      const { id, sourceId, content } = devicePhoto();
      const description = "A boat by the coast.";
      describePicture(id, change === "appears" ? "" : description);
      setLabFlag(db, "imageUnderstanding", change !== "enabled");
      const visible = change === "disappears" || change === "disabled";
      const search = createGatewaySearchPort({} as SearchPipeline, undefined, db);
      search.search = async ({ query }) => ({
        query,
        durationMs: 0,
        results: [{ documentId: id, sourceId, sourceType: "camera", title: "Coast" }],
      });
      const port = createGatewayDocumentPort(db);
      const reads = new CitationReads();
      const fetch = createFetchManyTool({ port, citationReads: reads });
      const recall = recallTool(search, fetch, () => true, undefined, Date.now, reads);
      const cite = createAnnotateManyTool({
        port,
        citationReads: reads,
        checkOwnerQuotes: () => true,
        originalsCurrent: search.originalsCurrent,
      });
      const turn = { sessionId: "photo", messageId: "cite", caller: { kind: "operator" as const } };
      const waiting = { ...turn, messageId: "recall" };
      const delivery: NonNullable<ToolContext["citationPublication"]> = {};
      const publication: NonNullable<ToolContext["citationPublication"]> = {};
      const before = await recall.invoke(
        { question: "Coast" },
        { ...waiting, citationPublication: delivery },
      );
      expect(before).toMatchObject({
        items: [{ document: { content: visible ? "Distant sail" : content } }],
      });
      await fetch.invoke({ documents: [{ documentId: id }] }, turn);
      const annotations = [
        { documentId: id, quote: visible ? "Distant sail" : "Phone says: cliff" },
      ];
      const result = await cite.invoke(
        { annotations },
        { ...turn, citationPublication: publication },
      );
      expect(result).toMatchObject({ items: [{ kind: "annotate.recorded" }] });
      if (change === "appears" || change === "disappears")
        describePicture(id, visible ? "" : description);
      else setLabFlag(db, "imageUnderstanding", !visible);
      expect((await port.fetch(id))?.document).toMatchObject({
        content: visible ? content : "Distant sail",
      });
      publication.check?.();
      expect(result).toMatchObject({ items: [{ code: "citation_read_required" }] });
      expect(delivery.check?.()).toMatchObject({ code: "recall_unavailable" });
      expect(reads.snapshot(waiting)).toEqual([]);
    },
  );

  test("checks the delivered caption state again before releasing a cited reply", async () => {
    const { id, sourceId } = devicePhoto();
    describePicture(id, "");
    const checks: boolean[] = [];
    const finished = Promise.withResolvers<void>();
    const service = new AgentService({
      ports: {
        search: createGatewaySearchPort({} as SearchPipeline, undefined, db),
        document: createGatewayDocumentPort(db),
      },
      systemPrompt: "test",
      labEnabled: () => true,
      backendFactory: () => ({
        name: "scripted",
        model: "scripted",
        async *runTurn(input) {
          const turn = { sessionId: input.sessionId, messageId: input.messageId };
          const read = input.tools.find((t) => t.name === "fetch_many")!;
          const cite = input.tools.find((t) => t.name === "annotate_many")!;
          const check = () => cite.canFinishWithCitations!(turn, [{ documentId: id, sourceId }]);
          const ctx = { ...turn, caller: input.caller };
          await read.invoke({ documents: [{ documentId: id }] }, ctx);
          const result = await cite.invoke(
            { annotations: [{ documentId: id, quote: "Phone says: cliff" }] },
            ctx,
          );
          if (result.kind !== "annotate.batch" || result.items[0]?.kind !== "annotate.recorded")
            throw Error("Expected a current citation");
          checks.push(check());
          describePicture(id, "A harbour.");
          checks.push(check());
          yield { type: "agent.message.end", payload: { ...turn, stopReason: "end_turn" } };
        },
      }),
      broadcastEvent: (event) => {
        if (event.type === "agent.message.end") finished.resolve();
      },
    });
    try {
      const { sessionId } = await service.createSession("fixture", {
        caller: { kind: "operator" },
      });
      service.sendMessage("fixture", sessionId, "What does the photo show?");
      await finished.promise;
      expect(checks).toEqual([true, false]);
    } finally {
      await service.dispose();
    }
  });

  test("does not reuse a partial receipt when a device description shifts the body", async () => {
    const { id } = devicePhoto();
    const port = createGatewayDocumentPort(db);
    const before = (await port.fetch(id, { originalsOnly: true }))!;
    const reads = new CitationReads();
    const turn = { sessionId: "a", messageId: "one" };
    reads.record(turn, before, false, { offset: 0, length: 12 });
    describePicture(id, "A boat by the coast.");
    const after = (await port.fetch(id))!;
    expect(after.document).toMatchObject({ content: "Distant sail" });
    expect(after.ref.snippet).toBe("Distant sail");
    const search = createGatewaySearchPort({} as SearchPipeline, undefined, db);
    const oldHit = { ...before.ref, snippet: "Phone says: cliff" };
    const preview = search.originalPreviews?.([oldHit])?.[0];
    expect(preview?.snippet).toBe("Distant sail");
    expect(preview).not.toHaveProperty("imageDescription");
    expect(search.originalPreviews?.([before.ref], new Set([id]))?.[0]?.snippet).toBe(
      "Distant sail",
    );
    expect(reads.resolveDetailed(turn, after, "Distant sail")).toMatchObject({
      ok: false,
      reason: "changed",
    });
    const automatic = (await port.fetch(id, { originalsOnly: true }))!;
    expect(automatic.document).not.toHaveProperty("caption");
    expect(automatic.readSnapshot?.version).toBe(after.readSnapshot?.version);
  });

  test.each(["share", "hide"] as const)(
    "filters document bodies and URL lookup with %s lists",
    async (action) => {
      for (const id of ["selected", "other", "unknown"]) {
        insertDocument({ id, sourceId: "files:test", title: id, content: `Body for ${id}` });
        db.prepare("UPDATE documents SET source_url = ? WHERE id = ?").run(
          `https://example.org/${id}`,
          id,
        );
      }
      publishProfile(db, "files", 5, LEDGER_PROFILE);
      // "unknown" was written before its source recorded labels, so no filter can place it.
      const labelled = db.prepare(
        "UPDATE documents SET metadata = json_set(metadata, '$.extra.labelIds', json(?)), source_version = 3 WHERE id = ?",
      );
      labelled.run(JSON.stringify(["L-chat"]), "selected");
      labelled.run(JSON.stringify(["L-other"]), "other");
      const authorization = createCorpusAuthorization(
        {
          principalId: "principal-example",
          grantId: "grant-example",
          grantRevision: 1,
          credentialId: "credential-example",
          accessTokenId: "token-example",
        },
        [
          {
            capability: "direct",
            sourceMode: "all",
            sourceIds: [],
            releaseMode: null,
            policyFamilyId: null,
            policyRevision: null,
            privacyPolicy: null,
            watches: "off" as const,
            agentAppApprovals: { cards: true, terminal: false, show: "answer" as const },
            filterRevision: 1,
            scopePolicies: [
              {
                sourceId: "files:test",
                audience: { accessLevel: "level-example", capability: "direct" },
                rules: [
                  {
                    action,
                    match: [{ capability: "membership", field: "extra.labelIds", id: "L-chat" }],
                  },
                ],
                otherwise: action === "share" ? "hide" : "share",
              },
            ],
          },
        ],
        "direct",
      )!;
      const docs = createGatewayDocumentPort(db, undefined, undefined, authorization);
      const urls = createGatewayDocumentByUrlPort(db, undefined, authorization);
      for (const id of ["selected", "other", "unknown"]) {
        const visible =
          id !== "unknown" && (action === "share" ? id === "selected" : id === "other");
        expect((await docs.fetch(id)) !== null).toBe(visible);
        expect((await urls.lookup(`https://example.org/${id}`)).ref !== undefined).toBe(visible);
      }
      insertDocument({
        id: "gateway-owned",
        sourceId: "unconfigured-raw",
        title: "Other source",
        content: "Fictional unrelated source.",
      });
      db.prepare("DELETE FROM sources WHERE id = ?").run("unconfigured-raw");
      db.prepare("UPDATE documents SET source_url = ? WHERE id = ?").run(
        "https://example.org/gateway-owned",
        "gateway-owned",
      );
      // A document of no configured source can quote what the filter hides.
      expect(await docs.fetch("gateway-owned")).toBeNull();
      expect((await urls.lookup("https://example.org/gateway-owned")).ref).toBeUndefined();
      expect(await createGatewayDocumentPort(db).fetch("gateway-owned")).not.toBeNull();
      expect(await createGatewayDocumentPort(db).fetch("unknown")).not.toBeNull();
    },
  );

  test("stable fetch surfaces memory while restricted fetch omits it", async () => {
    vi.stubEnv("OMNESIS_EXPERIMENTAL", "0");
    vi.stubEnv("OMNESIS_SYNTHETIC", "0");
    try {
      seedMemoryDocument();
      const result = await createGatewayDocumentPort(db).fetch("doc-memory");
      expect(result?.ref.annotations).toEqual([
        expect.objectContaining({ claim: "This schedule is a draft." }),
      ]);
      expect(result?.ref.openLoops).toBeUndefined();
      expect(result?.ref.temporalAnnotations).toBeUndefined();
      const restricted = createGatewayDocumentPort(
        db,
        undefined,
        undefined,
        restrictedAuthorization("allowlist", ["files:test"]),
      );
      expect((await restricted.fetch("doc-memory"))?.ref.annotations).toBeUndefined();
    } finally {
      vi.unstubAllEnvs();
    }
  });

  test("citation snapshots change on metadata ABA without changing the source body", async () => {
    insertDocument({
      id: "doc-receipt",
      sourceId: "files:test",
      title: "Prism log",
      content: "The prism glows.",
    });
    const port = createGatewayDocumentPort(db, undefined, { requireCitationRead: true });
    const before = await port.fetch("doc-receipt");
    expect(port.requiresCitationRead).toBe(true);
    expect(createGatewayDocumentPort(db).requiresCitationRead).toBe(false);
    expect(before?.readSnapshot?.documentId).toBe("doc-receipt");
    db.prepare("UPDATE documents SET title='Other heading' WHERE id='doc-receipt'").run();
    db.prepare("UPDATE documents SET title='Prism log' WHERE id='doc-receipt'").run();
    const after = await port.fetch("doc-receipt");
    expect(after?.document).toEqual(before?.document);
    expect(after?.readSnapshot?.version).not.toBe(before?.readSnapshot?.version);
  });

  test("a document's snippet ends before an instant its cut would split", async () => {
    const lead = "Shelter delivery notes. ".repeat(21).slice(0, 490);
    insertDocument({
      id: "doc-instant",
      sourceId: "files:test",
      title: "Delivery",
      content: `${lead}2026-10-18T17:28:00Z then unloading.`,
    });
    const out = await createGatewayDocumentPort(db).fetch("doc-instant");
    expect(out?.ref.snippet).toBe(lead);
  });

  test("emits mimeType from metadata.extra so renderers pick the file-type icon", async () => {
    insertDocument({
      id: "doc-pdf",
      sourceId: "google-drive:self",
      title: "Budget Report.pdf",
      content: "Revenue projections for Q4.",
      mimeType: "application/pdf",
    });

    const port = createGatewayDocumentPort(db);
    const out = await port.fetch("doc-pdf");
    expect(out?.ref.documentId).toBe("doc-pdf");
    expect(out?.ref.mimeType).toBe("application/pdf");
  });

  test("leaves mimeType undefined when the document has no mimeType in metadata", async () => {
    insertDocument({
      id: "doc-email",
      sourceId: "gmail:self",
      title: "Budget thread",
      content: "Discussion about the Q4 numbers.",
    });

    const port = createGatewayDocumentPort(db);
    const out = await port.fetch("doc-email");
    expect(out?.ref.documentId).toBe("doc-email");
    expect(out?.ref.mimeType).toBeUndefined();
  });

  test("rejects an oversized stored row before constructing a full document result", async () => {
    insertDocument({
      id: "doc-oversized",
      sourceId: "google-drive:self",
      title: "Synthetic oversized report",
      content: "x".repeat(1024),
    });

    const port = createGatewayDocumentPort(db, undefined, { maxStoredDocumentBytes: 256 });
    await expect(port.fetch("doc-oversized")).rejects.toThrow("read-size limit");

    const ordinaryPort = createGatewayDocumentPort(db);
    await expect(ordinaryPort.fetch("doc-oversized")).resolves.toMatchObject({
      document: { content: "x".repeat(1024) },
    });
  });

  test("refuses denied documents and omits neighbours for allowed documents", async () => {
    insertDocument({ id: "allowed", sourceId: "mail:alpha", title: "Allowed", content: "safe" });
    insertDocument({
      id: "denied",
      sourceId: "mail:beta",
      title: "Denied",
      content: "DENIED_CANARY",
    });
    seedLink("allowed", "related", "denied");
    const port = createGatewayDocumentPort(
      db,
      undefined,
      undefined,
      restrictedAuthorization("allowlist", ["mail:alpha"]),
    );
    await expect(port.fetch("denied")).resolves.toBeNull();
    await expect(port.fetch("allowed", { includeNeighbors: true })).resolves.toMatchObject({
      ref: { documentId: "allowed" },
    });
    expect((await port.fetch("allowed", { includeNeighbors: true }))?.neighbors).toBeUndefined();
  });

  test("a denylist never reaches a gateway-authored document, which no rule can name", async () => {
    insertDocument({ id: "allowed", sourceId: "mail:alpha", title: "Allowed", content: "safe" });
    insertDocument({ id: "denied", sourceId: "mail:beta", title: "Denied", content: "denied" });
    insertGatewayAuthoredDocument({
      id: "transcript",
      sourceId: "omnesis-chat",
      content: "TRANSCRIPT_CANARY",
    });
    insertGatewayAuthoredDocument({
      id: "loop-mirror",
      sourceId: "open-loops",
      content: "LOOP_CANARY",
    });
    const port = createGatewayDocumentPort(
      db,
      undefined,
      undefined,
      restrictedAuthorization("denylist", ["mail:beta"]),
    );
    await expect(port.fetch("allowed")).resolves.toMatchObject({ ref: { documentId: "allowed" } });
    await expect(port.fetch("denied")).resolves.toBeNull();
    await expect(port.fetch("transcript")).resolves.toBeNull();
    await expect(port.fetch("loop-mirror")).resolves.toBeNull();
  });
});

describe("createGatewayDocumentByUrlPort.lookup", () => {
  test("a denylist never resolves a URL to a gateway-authored document", async () => {
    insertDocument({ id: "allowed", sourceId: "mail:alpha", title: "Allowed", content: "safe" });
    db.prepare("UPDATE documents SET source_url = ? WHERE id = 'allowed'").run(
      "https://example.org/allowed",
    );
    insertGatewayAuthoredDocument({
      id: "transcript",
      sourceId: "omnesis-chat",
      content: "TRANSCRIPT_CANARY",
      sourceUrl: "https://example.org/transcript",
    });
    const port = createGatewayDocumentByUrlPort(
      db,
      undefined,
      restrictedAuthorization("denylist", ["mail:beta"]),
    );
    await expect(port.lookup("https://example.org/allowed")).resolves.toMatchObject({
      ref: { documentId: "allowed" },
    });
    const transcript = await port.lookup("https://example.org/transcript");
    expect(transcript.ref).toBeUndefined();
    expect(JSON.stringify(transcript)).not.toContain("TRANSCRIPT_CANARY");
  });
});

describe("createGatewaySearchPort.search", () => {
  /**
   * Fake pipeline returning a single hydrated result. Isolates the
   * `searchResultToDocRef` mapping (the SearchPort → DocRef hop the
   * agent uses most) from the search engine itself.
   */
  function fakePipeline(item: SearchResultItem): SearchPipeline {
    return fakePipelineMulti([item]);
  }

  /** Fake pipeline returning N hydrated results in rank order. */
  function fakePipelineMulti(items: SearchResultItem[]): SearchPipeline {
    return {
      search: async () => ({
        timing: { totalMs: 1 },
        results: items,
      }),
    } as unknown as SearchPipeline;
  }

  const baseItem: SearchResultItem = {
    documentId: "doc-pdf",
    sourceId: "google-drive:self",
    documentType: "file",
    title: "Budget Report.pdf",
    sourceCreatedAt: "2026-03-01T10:00:00Z",
    chunkText: "Revenue projections for Q4.",
    score: 1,
  };

  test("hands a literal query to the pipeline as literal, and a typed one as typed", async () => {
    const seen: { text: string; literal?: boolean }[] = [];
    const pipeline = {
      search: async (query: { text: string; literal?: boolean }) => {
        seen.push({ text: query.text, ...(query.literal ? { literal: true } : {}) });
        return { timing: { totalMs: 1 }, results: [] };
      },
    } as unknown as SearchPipeline;
    const port = createGatewaySearchPort(pipeline);
    await port.search({ query: "Ticket #4821 moved from:billing", literal: true });
    await port.search({ query: "budget" });
    expect(seen).toEqual([
      { text: "Ticket #4821 moved from:billing", literal: true },
      { text: "budget" },
    ]);
  });

  test("names who waits for its searches, whatever context the call arrives in", async () => {
    const seen: (string | null)[] = [];
    const pipeline = {
      search: async () => {
        seen.push(getActivePriority());
        return { timing: { totalMs: 1 }, results: [] };
      },
    } as unknown as SearchPipeline;
    const asked = createGatewaySearchPort(pipeline);
    const brain = createGatewaySearchPort(
      pipeline,
      undefined,
      undefined,
      undefined,
      true,
      "background",
    );
    await asked.search({ query: "budget" });
    await runWithPriority("background", () => asked.search({ query: "budget" }));
    await runWithPriority("user", () => brain.search({ query: "budget" }));
    expect(seen).toEqual(["user", "user", "background"]);
  });

  test("stable search surfaces grounded memory without experimental loops", async () => {
    vi.stubEnv("OMNESIS_EXPERIMENTAL", "0");
    vi.stubEnv("OMNESIS_SYNTHETIC", "0");
    try {
      seedMemoryDocument();
      const port = createGatewaySearchPort(
        fakePipeline({ ...baseItem, documentId: "doc-memory", sourceId: "files:test" }),
        undefined,
        db,
      );
      const result = await port.search({ query: "project schedule" });
      expect(result.results[0]?.annotations).toEqual([
        expect.objectContaining({ claim: "This schedule is a draft." }),
      ]);
      expect(result.results[0]?.openLoops).toBeUndefined();
      expect(result.results[0]?.temporalAnnotations).toBeUndefined();
    } finally {
      vi.unstubAllEnvs();
    }
  });

  test("reads the query's own dates in the asker's zone", async () => {
    const seen: Array<{ timeZone?: string }> = [];
    const pipeline = {
      search: async (query: { timeZone?: string }) => {
        seen.push(query);
        return { timing: { totalMs: 1 }, results: [] };
      },
    } as unknown as SearchPipeline;
    const port = createGatewaySearchPort(pipeline);
    await port.search({ query: "receipts last week", timeZone: "Asia/Tokyo" });
    await port.search({ query: "receipts last week" });
    expect(seen.map((q) => q.timeZone)).toEqual(["Asia/Tokyo", undefined]);
  });

  test("carries mimeType from the search result into the DocRef", async () => {
    const port = createGatewaySearchPort(
      fakePipeline({ ...baseItem, mimeType: "application/pdf" }),
    );
    const out = await port.search({ query: "budget report" });
    expect(out.results[0]?.documentId).toBe("doc-pdf");
    expect(out.results[0]?.mimeType).toBe("application/pdf");
  });

  test("tells the model how to show a picture match, and says nothing without one", async () => {
    const match = await createGatewaySearchPort(
      fakePipelineMulti([{ ...baseItem, imageMatch: true }, baseItem]),
    ).search({ query: "red bicycle" });
    expect(match.note).toContain("annotate_many");
    expect(match.note).toContain("no quote");
    expect(match.note).toContain("little or no text");
    const text = await createGatewaySearchPort(fakePipeline(baseItem)).search({ query: "budget" });
    expect(text.note).toBeUndefined();
  });

  test("names the sources pictures come from beside the hits", async () => {
    const photo = { ...baseItem, sourceId: "gallery:local" };
    const sent = { ...baseItem, sourceId: "chat-app:account-7" };
    const only = await createGatewaySearchPort(fakePipelineMulti([sent, photo, sent])).search({
      query: "red bicycle",
      filters: { imagesOnly: true },
    });
    expect(only.note).toContain("come from: Chat App (2), Gallery (1).");
    expect(only.note).not.toContain("account-7");
    // Outside a pictures-only search, only the picture matches are pictures.
    const mixed = await createGatewaySearchPort(
      fakePipelineMulti([{ ...sent, imageMatch: true }, photo]),
    ).search({ query: "red bicycle" });
    expect(mixed.note).toContain("come from: Chat App (1).");
  });

  test("drops the cut tail of an instant a chunk ends on from its snippet", async () => {
    const port = createGatewaySearchPort(
      fakePipeline({ ...baseItem, chunkText: "Review moved to 2026-10-18T17:28" }),
    );
    const out = await port.search({ query: "review" });
    expect(out.results[0]?.snippet).toBe("Review moved to ");
  });

  test("leaves mimeType undefined when the search result has none", async () => {
    const port = createGatewaySearchPort(fakePipeline(baseItem));
    const out = await port.search({ query: "budget report" });
    expect(out.results[0]?.mimeType).toBeUndefined();
  });

  test("hands a separate hard source intersection to ranking and drops denied canaries", async () => {
    insertDocument({ id: "alpha", sourceId: "mail:alpha", title: "Alpha", content: "safe" });
    insertDocument({ id: "beta", sourceId: "mail:beta", title: "Beta", content: "DENIED_CANARY" });
    insertDocument({ id: "future", sourceId: "mail:future", title: "Future", content: "future" });
    const search = vi.fn<SearchPipeline["search"]>(async () => ({
      query: { original: "source:mail DENIED_CANARY" },
      timing: { totalMs: 1 },
      results: [
        { ...baseItem, documentId: "beta", sourceId: "mail:beta", chunkText: "DENIED_CANARY" },
        {
          ...baseItem,
          documentId: "future",
          sourceId: "mail:future",
          chunkText: "future",
          refCount: 9,
        },
      ],
    }));
    const port = createGatewaySearchPort(
      { search } as unknown as SearchPipeline,
      undefined,
      db,
      restrictedAuthorization("denylist", ["mail:beta"]),
    );
    const result = await port.search({ query: "source:mail DENIED_CANARY" });
    expect(search.mock.calls[0]?.[1]).toEqual({ sourceIds: ["mail:alpha", "mail:future"] });
    expect(result.results.map((item) => item.documentId)).toEqual(["future"]);
    expect(result.results[0]?.refCount).toBeUndefined();
    expect(JSON.stringify(result.results)).not.toContain("DENIED_CANARY");
  });

  test("a denylist search drops a gateway-authored hit the pipeline let through", async () => {
    insertDocument({ id: "alpha", sourceId: "mail:alpha", title: "Alpha", content: "safe" });
    insertGatewayAuthoredDocument({
      id: "transcript",
      sourceId: "omnesis-chat",
      content: "TRANSCRIPT_CANARY",
    });
    const search = vi.fn<SearchPipeline["search"]>(async () => ({
      query: { original: "canary" },
      timing: { totalMs: 1 },
      results: [
        { ...baseItem, documentId: "alpha", sourceId: "mail:alpha", chunkText: "safe" },
        {
          ...baseItem,
          documentId: "transcript",
          sourceId: "omnesis-chat",
          chunkText: "TRANSCRIPT_CANARY",
        },
      ],
    }));
    const port = createGatewaySearchPort(
      { search } as unknown as SearchPipeline,
      undefined,
      db,
      restrictedAuthorization("denylist", ["mail:beta"]),
    );
    const result = await port.search({ query: "canary" });
    expect(search.mock.calls[0]?.[1]).toEqual({ sourceIds: ["mail:alpha"] });
    expect(result.results.map((item) => item.documentId)).toEqual(["alpha"]);
    expect(JSON.stringify(result.results)).not.toContain("TRANSCRIPT_CANARY");
  });

  test("a restricted search refuses person and tag filters by name instead of dropping them", async () => {
    insertDocument({ id: "alpha", sourceId: "mail:alpha", title: "Alpha", content: "safe" });
    const search = vi.fn<SearchPipeline["search"]>(async () => ({
      query: { original: "" },
      timing: { totalMs: 1 },
      results: [],
    }));
    const port = createGatewaySearchPort(
      { search } as unknown as SearchPipeline,
      undefined,
      db,
      restrictedAuthorization("allowlist", ["mail:alpha"]),
    );
    await expect(port.search({ query: "budget from:maya" })).rejects.toThrow(
      /the from:maya filter is not available/,
    );
    await expect(port.search({ query: "budget to:maya" })).rejects.toThrow(/to:maya filter/);
    await expect(port.search({ query: "budget with:maya" })).rejects.toThrow(/with:maya filter/);
    await expect(port.search({ query: "budget tag:work" })).rejects.toThrow(/tag:work filter/);
    await expect(port.search({ query: "budget #work" })).rejects.toThrow(/#work filter/);
    await expect(port.search({ query: "budget from:maya tag:work" })).rejects.toThrow(
      /the from:maya, tag:work filters are not available to it\. Remove them/,
    );
    expect(search).not.toHaveBeenCalled();
    await expect(
      port.search({ query: "budget type:email after:2026-01-01" }),
    ).resolves.toMatchObject({ results: [] });
    expect(search).toHaveBeenCalledOnce();
  });

  test("a restricted literal search keeps filter-like words as text and stays inside the grant", async () => {
    insertDocument({ id: "alpha", sourceId: "mail:alpha", title: "Alpha", content: "safe" });
    insertDocument({ id: "beta", sourceId: "mail:beta", title: "Beta", content: "safe" });
    const search = vi.fn<SearchPipeline["search"]>(async () => ({
      query: { original: "" },
      timing: { totalMs: 1 },
      results: [],
    }));
    const port = createGatewaySearchPort(
      { search } as unknown as SearchPipeline,
      undefined,
      db,
      restrictedAuthorization("allowlist", ["mail:alpha"]),
    );
    await expect(
      port.search({ query: "Ask from:maya about #work", literal: true }),
    ).resolves.toMatchObject({ results: [] });
    expect(search).toHaveBeenCalledOnce();
    const [asked, boundary] = search.mock.calls[0];
    expect(asked).toMatchObject({ text: "Ask from:maya about #work", literal: true });
    expect(asked.filters).toBeUndefined();
    expect(boundary?.sourceIds).toContain("mail:alpha");
    expect(boundary?.sourceIds).not.toContain("mail:beta");
  });

  test("a refused filter is a typed error naming the token as the caller typed it", async () => {
    const search = vi.fn<SearchPipeline["search"]>();
    const port = createGatewaySearchPort(
      { search } as unknown as SearchPipeline,
      undefined,
      db,
      restrictedAuthorization("allowlist", ["mail:alpha"]),
    );
    const failure = await port.search({ query: "budget by:maya" }).catch((error) => error);
    expect(failure).toBeInstanceOf(UnsupportedSearchFilterError);
    expect((failure as UnsupportedSearchFilterError).tokens).toEqual(["by:maya"]);
    expect((failure as Error).message).toContain("by:maya");
    expect((failure as Error).message).not.toContain("from:");
    expect(search).not.toHaveBeenCalled();
  });

  test("an authorization without a database is refused at construction", () => {
    const search = vi.fn<SearchPipeline["search"]>();
    expect(() =>
      createGatewaySearchPort(
        { search } as unknown as SearchPipeline,
        undefined,
        undefined as unknown as Db,
        restrictedAuthorization("allowlist", ["mail:alpha"]),
      ),
    ).toThrow(/needs the database/);
  });

  test("an unrestricted search keeps forwarding person and tag filters", async () => {
    const search = vi.fn<SearchPipeline["search"]>(async () => ({
      query: { original: "" },
      timing: { totalMs: 1 },
      results: [],
    }));
    const port = createGatewaySearchPort({ search } as unknown as SearchPipeline, undefined, db);
    await expect(port.search({ query: "budget from:maya #work" })).resolves.toMatchObject({
      results: [],
    });
    expect(search).toHaveBeenCalledOnce();
  });

  // ─── refCount surfacing ─────────────────────────────────────────────────

  test("surfaces refCount onto the DocRef", async () => {
    const port = createGatewaySearchPort(fakePipeline({ ...baseItem, refCount: 7 }));
    const out = await port.search({ query: "budget report" });
    expect(out.results[0]?.refCount).toBe(7);
  });

  test("omits refCount when the stage set none (isolated doc)", async () => {
    const port = createGatewaySearchPort(fakePipeline(baseItem));
    const out = await port.search({ query: "budget report" });
    expect(out.results[0]?.refCount).toBeUndefined();
  });

  test("omits an explicit refCount of 0 (sparse-by-construction; pins the > 0 guard)", async () => {
    const port = createGatewaySearchPort(fakePipeline({ ...baseItem, refCount: 0 }));
    const out = await port.search({ query: "budget report" });
    expect(out.results[0]?.refCount).toBeUndefined();
  });

  // ─── Top-hit breadcrumb ─────────────────────────────────────────────────

  test("attaches a 1-hop breadcrumb to a top hit", async () => {
    insertDocument({
      id: "seed-hit",
      sourceId: "gmail:self",
      title: "Q4 Vendor Assessment",
      content: "the email body",
    });
    insertDocument({
      id: "att-1",
      sourceId: "gmail:self",
      title: "Q4-Vendor-Assessment.pdf",
      content: "the pdf",
    });
    seedLink("seed-hit", "contains", "att-1");

    const port = createGatewaySearchPort(
      fakePipeline({ ...baseItem, documentId: "seed-hit", sourceId: "gmail:self" }),
      undefined,
      db,
    );
    const out = await port.search({ query: "vendor assessment" });
    const crumbs = out.results[0]?.breadcrumb;
    expect(crumbs).toHaveLength(1);
    expect(crumbs?.[0]).toMatchObject({
      documentId: "att-1",
      title: "Q4-Vendor-Assessment.pdf",
      edge: "contains",
    });
  });

  test("asks for pictures only when the call does", async () => {
    const seen: unknown[] = [];
    const pipeline = {
      search: async (query: { imagesOnly?: boolean }) => {
        seen.push(query.imagesOnly);
        return { timing: { totalMs: 1 }, results: [] };
      },
    } as unknown as SearchPipeline;
    const port = createGatewaySearchPort(pipeline);
    await port.search({ query: "kite", filters: { imagesOnly: true } });
    await port.search({ query: "kite" });
    expect(seen).toEqual([true, undefined]);
  });

  test("says what a found picture shows, unless its snippet already does", async () => {
    vi.stubEnv("OMNESIS_EXPERIMENTAL", "1");
    for (const id of ["by-name", "by-description", "plain"]) {
      insertDocument({ id, sourceId: "files:test", title: `${id}.png`, content: id });
    }
    describePicture("by-name", LONG_DESCRIPTION);
    describePicture("by-description", "A red kite.");
    const hit = (documentId: string, chunkText: string) => ({
      ...baseItem,
      documentId,
      sourceId: "files:test",
      chunkText,
    });
    const port = createGatewaySearchPort(
      fakePipelineMulti([
        hit("by-name", "by-name.png"),
        hit("by-description", `${CAPTION_LABEL} A red kite.`),
        hit("plain", "plain"),
      ]),
      undefined,
      db,
    );
    const { results } = await port.search({ query: "kite" });
    expect(results.map((ref) => ref.imageDescription)).toEqual([
      `${CAPTION_LABEL} ${LONG_DESCRIPTION}`,
      undefined,
      undefined,
    ]);
  });

  test("a linked picture carries the start of its description", async () => {
    vi.stubEnv("OMNESIS_EXPERIMENTAL", "1");
    insertDocument({ id: "seed-hit", sourceId: "gmail:self", title: "Trip", content: "x" });
    insertDocument({ id: "att-1", sourceId: "gmail:self", title: "IMG_1.jpg", content: "y" });
    seedLink("seed-hit", "contains", "att-1");
    describePicture("att-1", LONG_DESCRIPTION);
    const start = expect.stringMatching(
      new RegExp(`^${CAPTION_LABEL.replace(/[()]/g, "\\$&")} A red kite .{100,150}…$`),
    ) as string;

    const search = createGatewaySearchPort(
      fakePipeline({ ...baseItem, documentId: "seed-hit", sourceId: "gmail:self" }),
      undefined,
      db,
    );
    const { results } = await search.search({ query: "trip" });
    expect(results[0]?.breadcrumb?.[0]).toMatchObject({
      documentId: "att-1",
      imageDescription: start,
    });

    const read = await createGatewayDocumentPort(db).fetch("seed-hit", { includeNeighbors: true });
    expect(read?.neighbors?.[0]).toMatchObject({ documentId: "att-1", imageDescription: start });

    const trail = await createGatewayTrailPort(db, noAnalytics).build(["seed-hit"]);
    const docs = trail.events.flatMap((event) => [event, ...event.attachments]).map((e) => e.doc);
    expect(docs.find((doc) => doc?.documentId === "att-1")?.imageDescription).toEqual(start);
    expect(docs.find((doc) => doc?.documentId === "seed-hit")).not.toHaveProperty(
      "imageDescription",
    );
  });

  test("graph context replaces the breadcrumb", async () => {
    insertDocument({ id: "seed-hit", sourceId: "gmail:self", title: "Hit", content: "x" });
    insertDocument({ id: "att-1", sourceId: "gmail:self", title: "Attachment", content: "y" });
    seedLink("seed-hit", "contains", "att-1");
    const pipeline = {
      ...fakePipeline({ ...baseItem, documentId: "seed-hit", sourceId: "gmail:self" }),
      agentSearchV2Enabled: true,
    } as unknown as SearchPipeline;
    const out = await createGatewaySearchPort(pipeline, undefined, db).search({ query: "hit" });
    expect(out.results[0]?.breadcrumb).toBeUndefined();
  });

  test("a hit with no neighbours gets no breadcrumb", async () => {
    insertDocument({ id: "seed-hit", sourceId: "gmail:self", title: "Hit", content: "x" });
    const port = createGatewaySearchPort(
      fakePipeline({ ...baseItem, documentId: "seed-hit", sourceId: "gmail:self" }),
      undefined,
      db,
    );
    const out = await port.search({ query: "x" });
    expect(out.results[0]?.breadcrumb).toBeUndefined();
  });

  test("breadcrumbs attach only to the top 3 hits, never the 4th (pins BREADCRUMB_TOP_N)", async () => {
    // Four hits, each with its own attachment neighbour. The breadcrumb cap
    // must walk the top 3 and leave the 4th bare regardless of its neighbour.
    const items: SearchResultItem[] = [];
    for (let i = 0; i < 4; i++) {
      insertDocument({ id: `hit-${i}`, sourceId: "gmail:self", title: `Hit ${i}`, content: "x" });
      insertDocument({ id: `att-${i}`, sourceId: "gmail:self", title: `Att ${i}`, content: "y" });
      seedLink(`hit-${i}`, "contains", `att-${i}`);
      items.push({ ...baseItem, documentId: `hit-${i}`, sourceId: "gmail:self" });
    }
    const port = createGatewaySearchPort(fakePipelineMulti(items), undefined, db);
    const out = await port.search({ query: "hits" });

    expect(out.results[0]?.breadcrumb).toHaveLength(1);
    expect(out.results[1]?.breadcrumb).toHaveLength(1);
    expect(out.results[2]?.breadcrumb).toHaveLength(1);
    expect(out.results[3]?.breadcrumb).toBeUndefined();
  });
});

// ─── Document-port neighbours: includeNeighbors honored ──────────────────────

describe("createGatewayDocumentPort.fetch — includeNeighbors", () => {
  function seedSeedAndNeighbor() {
    insertDocument({
      id: "doc-seed",
      sourceId: "gmail:self",
      title: "Vendor email",
      content: "Please see the attached assessment.",
    });
    insertDocument({
      id: "doc-att",
      sourceId: "gmail:self",
      title: "Q4-Vendor-Assessment.pdf",
      content: "the attached pdf body",
      mimeType: "application/pdf",
    });
    seedLink("doc-seed", "contains", "doc-att");
  }

  test("returns neighbours when includeNeighbors:true", async () => {
    seedSeedAndNeighbor();
    const out = await createGatewayDocumentPort(db).fetch("doc-seed", { includeNeighbors: true });
    expect(out?.neighbors).toBeDefined();
    expect(out?.neighbors?.map((n) => n.documentId)).toEqual(["doc-att"]);
    const att = out?.neighbors?.[0];
    expect(att).toMatchObject({ documentId: "doc-att", mimeType: "application/pdf" });
    // The neighbour DocRef carries NO snippet — a neighbour is a pointer, not
    // a payload (the re-bill multiplier).
    expect(att?.snippet).toBeUndefined();
    // One neighbour, all returned → not truncated.
    expect(out?.neighborsTruncated).toBe(false);
  });

  test("sets neighborsTruncated when the doc has more neighbours than the cap", async () => {
    insertDocument({
      id: "thread-seed",
      sourceId: "gmail:self",
      title: "Thread head",
      content: "x",
    });
    for (let i = 0; i < 12; i++) {
      insertDocument({
        id: `reply-${i}`,
        sourceId: "gmail:self",
        title: `Reply ${i}`,
        content: "y",
      });
      seedLink("thread-seed", "part-of-thread", `reply-${i}`);
    }
    const out = await createGatewayDocumentPort(db).fetch("thread-seed", {
      includeNeighbors: true,
    });
    expect(out?.neighbors).toBeDefined();
    expect(out?.neighborsTruncated).toBe(true);
  });

  test("under graph context, neighbours follow only the structural links", async () => {
    seedSeedAndNeighbor();
    insertDocument({ id: "doc-phone", sourceId: "notes:self", title: "Same number", content: "z" });
    seedLink("doc-seed", "shares-phone", "doc-phone");
    const legacy = await createGatewayDocumentPort(db).fetch("doc-seed", {
      includeNeighbors: true,
    });
    expect(legacy?.neighbors?.map((n) => n.documentId).sort()).toEqual(["doc-att", "doc-phone"]);
    const graph = await createGatewayDocumentPort(db, undefined, { graphContext: true }).fetch(
      "doc-seed",
      { includeNeighbors: true },
    );
    expect(graph?.neighbors?.map((n) => n.documentId)).toEqual(["doc-att"]);
  });

  test("under graph context, an Omnesis answer that references the document is not a neighbour", async () => {
    seedSeedAndNeighbor();
    insertDocument({
      id: "doc-answer",
      sourceId: OMNESIS_CHAT_SOURCE_ID,
      title: "Answer",
      content: "a",
    });
    seedLink("doc-answer", "references", "doc-seed");
    const graph = await createGatewayDocumentPort(db, undefined, { graphContext: true }).fetch(
      "doc-seed",
      { includeNeighbors: true },
    );
    expect(graph?.neighbors?.map((n) => n.documentId)).toEqual(["doc-att"]);
  });

  test("returns NO neighbours when includeNeighbors is not set", async () => {
    seedSeedAndNeighbor();
    const out = await createGatewayDocumentPort(db).fetch("doc-seed");
    expect(out?.neighbors).toBeUndefined();
  });
});

// ─── Trail port: honest trace_connections budget ───────────────────────────────────

describe("createGatewayTrailPort.build — default depth budget", () => {
  /** A linear chain chain-0 → chain-1 → … → chain-N via intra-source links. */
  function seedChain(n: number) {
    for (let i = 0; i <= n; i++) {
      insertDocument({
        id: `chain-${i}`,
        sourceId: "notion:self",
        title: `Page ${i}`,
        content: "x",
      });
    }
    for (let i = 0; i < n; i++) seedLink(`chain-${i}`, "references", `chain-${i + 1}`);
  }

  test("an unparameterised trail honours the documented depth-4 budget", async () => {
    seedChain(6); // depth-4 walk reaches chain-0..chain-4 only = 5 docs
    const trail = await createGatewayTrailPort(db, noAnalytics).build(["chain-0"]);
    expect(trail.stats.visited).toBe(5);
  });

  test("an explicit depth arg overrides the default", async () => {
    seedChain(6);
    const trail = await createGatewayTrailPort(db, noAnalytics).build(["chain-0"], { depth: 2 });
    expect(trail.stats.visited).toBe(3); // chain-0..chain-2
  });
});

describe("createGatewaySearchPort — the agent's own conversation", () => {
  /**
   * Each conversation is written back as one document, so once a turn has
   * been persisted the next turn can retrieve the record of the conversation
   * it is currently having. The agent cannot recognise that document as
   * itself; the port removes it.
   *
   * All fixture data is invented — never corpus-derived.
   */
  const CONVERSATION_ID = "s_11111111-2222-3333-4444-555555555555";

  function insertConversationDoc(externalId: string, docId: string, title: string) {
    db.prepare(
      `INSERT INTO documents
         (id, provider_id, source_id, external_id, title, content, content_hash,
          metadata, source_created_at, source_updated_at, ingested_at, updated_at)
       VALUES (?, 'system', 'omnesis-chat', ?, ?, 'transcript', 'hash-' || ?, ?,
               '2026-03-01', '2026-03-01', '2026-03-01', '2026-03-01')`,
    ).run(docId, externalId, title, docId, JSON.stringify({ documentType: "omnesis-chat" }));
  }

  function chatItem(documentId: string, title: string): SearchResultItem {
    return {
      documentId,
      sourceId: "omnesis-chat",
      documentType: "omnesis-chat",
      title,
      sourceCreatedAt: "2026-03-01T10:00:00Z",
      chunkText: "an earlier exchange",
      score: 1,
    };
  }

  const otherItem: SearchResultItem = {
    documentId: "doc-email",
    sourceId: "gmail:self",
    documentType: "email",
    title: "Quarterly summary",
    sourceCreatedAt: "2026-03-01T10:00:00Z",
    chunkText: "the figures",
    score: 0.9,
  };

  test("drops the in-progress conversation from its own results", async () => {
    insertConversationDoc(CONVERSATION_ID, "doc-self", "This very conversation");
    const pipeline = {
      search: async () => ({
        timing: { totalMs: 1 },
        results: [chatItem("doc-self", "This very conversation"), otherItem],
      }),
    } as unknown as SearchPipeline;

    const port = createGatewaySearchPort(pipeline, undefined, db);
    const out = await port.search({
      query: "what did we decide",
      currentConversationId: CONVERSATION_ID,
    });
    expect(out.results.map((r) => r.documentId)).toEqual(["doc-email"]);
  });

  test("keeps other past conversations — only the current one is excluded", async () => {
    insertConversationDoc(CONVERSATION_ID, "doc-self", "This very conversation");
    insertConversationDoc("s_99999999-8888-7777-6666-555555555555", "doc-earlier", "An older one");
    const pipeline = {
      search: async () => ({
        timing: { totalMs: 1 },
        results: [
          chatItem("doc-self", "This very conversation"),
          chatItem("doc-earlier", "An older one"),
        ],
      }),
    } as unknown as SearchPipeline;

    const port = createGatewaySearchPort(pipeline, undefined, db);
    const out = await port.search({
      query: "what did we decide",
      currentConversationId: CONVERSATION_ID,
    });
    // The user's own words in earlier conversations stay retrievable; it is
    // only reading this turn's own transcript back that is circular.
    expect(out.results.map((r) => r.documentId)).toEqual(["doc-earlier"]);
  });

  test("is a no-op before this conversation has been persisted", async () => {
    // First turn: nothing written back yet, so there is no document to drop.
    const pipeline = {
      search: async () => ({ timing: { totalMs: 1 }, results: [otherItem] }),
    } as unknown as SearchPipeline;
    const port = createGatewaySearchPort(pipeline, undefined, db);
    const out = await port.search({
      query: "anything",
      currentConversationId: CONVERSATION_ID,
    });
    expect(out.results.map((r) => r.documentId)).toEqual(["doc-email"]);
  });

  test("does not hand the conversation back as a breadcrumb of its own citation", async () => {
    // Every citation this conversation has made is an edge from the
    // conversation document to the cited one, and the breadcrumb walk is
    // bidirectional — so the conversation is a neighbour of everything it has
    // already cited. Filtering the result list alone would still leak its id.
    insertConversationDoc(CONVERSATION_ID, "doc-self", "This very conversation");
    insertDocument({
      id: "doc-cited",
      sourceId: "gmail:self",
      title: "Quarterly summary",
      content: "the figures",
    });
    seedLink("doc-self", "cited", "doc-cited");

    const pipeline = {
      search: async () => ({
        timing: { totalMs: 1 },
        results: [
          {
            documentId: "doc-cited",
            sourceId: "gmail:self",
            documentType: "email",
            title: "Quarterly summary",
            sourceCreatedAt: "2026-03-01T10:00:00Z",
            chunkText: "the figures",
            score: 1,
          } satisfies SearchResultItem,
        ],
      }),
    } as unknown as SearchPipeline;

    const port = createGatewaySearchPort(pipeline, undefined, db);
    const out = await port.search({
      query: "quarterly",
      currentConversationId: CONVERSATION_ID,
    });
    expect(out.results.map((r) => r.documentId)).toEqual(["doc-cited"]);
    const breadcrumbIds = (out.results[0]?.breadcrumb ?? []).map((b) => b.documentId);
    expect(breadcrumbIds).not.toContain("doc-self");
  });

  test("still surfaces ordinary neighbours in the breadcrumb", async () => {
    // The exclusion must not silence the breadcrumb wholesale.
    insertConversationDoc(CONVERSATION_ID, "doc-self", "This very conversation");
    insertDocument({
      id: "doc-cited",
      sourceId: "gmail:self",
      title: "Quarterly summary",
      content: "the figures",
    });
    insertDocument({
      id: "doc-attach",
      sourceId: "gmail:self",
      title: "figures.pdf",
      content: "a table",
    });
    seedLink("doc-self", "cited", "doc-cited");
    seedLink("doc-cited", "contains", "doc-attach");

    const pipeline = {
      search: async () => ({
        timing: { totalMs: 1 },
        results: [
          {
            documentId: "doc-cited",
            sourceId: "gmail:self",
            documentType: "email",
            title: "Quarterly summary",
            sourceCreatedAt: "2026-03-01T10:00:00Z",
            chunkText: "the figures",
            score: 1,
          } satisfies SearchResultItem,
        ],
      }),
    } as unknown as SearchPipeline;

    const port = createGatewaySearchPort(pipeline, undefined, db);
    const out = await port.search({
      query: "quarterly",
      currentConversationId: CONVERSATION_ID,
    });
    const breadcrumbIds = (out.results[0]?.breadcrumb ?? []).map((b) => b.documentId);
    expect(breadcrumbIds).toContain("doc-attach");
    expect(breadcrumbIds).not.toContain("doc-self");
  });

  test("leaves results untouched when the caller names no conversation", async () => {
    insertConversationDoc(CONVERSATION_ID, "doc-self", "This very conversation");
    const pipeline = {
      search: async () => ({
        timing: { totalMs: 1 },
        results: [chatItem("doc-self", "This very conversation")],
      }),
    } as unknown as SearchPipeline;
    const port = createGatewaySearchPort(pipeline, undefined, db);
    const out = await port.search({ query: "anything" });
    expect(out.results.map((r) => r.documentId)).toEqual(["doc-self"]);
  });
});

test("restricted search never reads or exposes global retrieval coverage", async () => {
  const retrievalCoverage = vi.fn(() => ({
    status: "unknown" as const,
    corpusBoundary: "GLOBAL_ACTIVITY_CANARY",
    publishedThrough: null,
    notice: "private",
  }));
  const search = vi.fn(async () => ({
    query: { original: "workshop" },
    timing: { totalMs: 1 },
    results: [],
  }));
  const port = createGatewaySearchPort(
    { search, retrievalCoverage } as unknown as SearchPipeline,
    undefined,
    db,
    restrictedAuthorization("allowlist", ["mail:alpha"]),
  );
  const result = await port.search({ query: "workshop" });
  expect(retrievalCoverage).not.toHaveBeenCalled();
  expect(result).not.toHaveProperty("coverage");
});

test("search coverage is captured before asynchronous retrieval changes publication state", async () => {
  const coverage = {
    status: "catching_up" as const,
    corpusBoundary: "2027-01-04T10:00:00.000Z",
    publishedThrough: null,
    notice: "Do not infer absence.",
  };
  const retrievalCoverage = vi.fn(() => ({ ...coverage }));
  const search = vi.fn(async () => {
    expect(retrievalCoverage).toHaveBeenCalledTimes(1);
    return { query: { original: "workshop" }, timing: { totalMs: 1 }, results: [] };
  });
  const port = createGatewaySearchPort({ search, retrievalCoverage } as unknown as SearchPipeline);
  expect(await port.search({ query: "workshop" })).toMatchObject({ coverage });
});

test("disabled Tasks withholds task mirrors from fetch, URL lookup, search and graph neighbors", async () => {
  vi.stubEnv("OMNESIS_EXPERIMENTAL", "1");
  try {
    setLabFlag(db, "tasks", false);
    insertGatewayAuthoredDocument({
      id: "task-native",
      sourceId: "open-loops",
      content: "A personal task",
      sourceUrl: "https://example.org/task",
    });
    insertGatewayAuthoredDocument({
      id: "task-knowledge",
      sourceId: "brain-knowledge",
      content: "A mirrored task",
      sourceUrl: "https://example.org/task-mirror",
    });
    db.prepare(
      `INSERT INTO knowledge_nodes (id,kind,title,markdown,plain_text,revision,meaning_revision,meaning_hash,validity,metadata_json,fields_json,created_at,updated_at)
      VALUES ('task-knowledge','loop','A task','A task','A task',1,1,'test-hash','current','{}','{}',1,1)`,
    ).run();
    insertDocument({
      id: "original",
      sourceId: "files:test",
      title: "Original document",
      content: "Source content",
    });
    seedLink("original", "outbound", "task-native");
    seedLink("original", "outbound", "task-knowledge");
    const docs = createGatewayDocumentPort(db);
    expect(await docs.fetch("task-native")).toBeNull();
    expect(await docs.fetch("task-knowledge")).toBeNull();
    const original = await docs.fetch("original", { includeNeighbors: true });
    expect(original?.neighbors ?? []).toEqual([]);
    expect(
      (await createGatewayDocumentByUrlPort(db).lookup("https://example.org/task-mirror")).ref,
    ).toBeUndefined();
    const search = vi.fn(async () => ({
      timing: { totalMs: 1 },
      results: [
        {
          documentId: "task-native",
          sourceId: "open-loops",
          documentType: "task",
          title: "Task",
          chunkText: "Private task",
          score: 1,
        },
        {
          documentId: "task-knowledge",
          sourceId: "brain-knowledge",
          documentType: "knowledge",
          title: "Task",
          chunkText: "Private task",
          score: 1,
        },
        {
          documentId: "original",
          sourceId: "files:test",
          documentType: "file",
          title: "Original document",
          chunkText: "Source content",
          score: 1,
        },
      ],
    }));
    const result = await createGatewaySearchPort(
      { search } as unknown as SearchPipeline,
      undefined,
      db,
    ).search({ query: "task" });
    expect(result.results.map((row) => row.documentId)).toEqual(["original"]);
    expect(result.results[0]?.breadcrumb).toBeUndefined();
    expect(search).toHaveBeenCalledWith(
      expect.objectContaining({ cognitiveProjection: false }),
      undefined,
      expect.objectContaining({ agentContext: true }),
    );
  } finally {
    vi.unstubAllEnvs();
  }
});
