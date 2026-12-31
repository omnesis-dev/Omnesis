// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Database from "better-sqlite3";
import { z } from "zod";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  createTemporalAnnotationTables,
  listTemporalAnnotationsAwaitingRefile,
  listUngroundedTemporalAnnotationsForDoc,
  queryTemporalAnnotationOverlap,
  queryTemporalAnnotationReconcileCandidates,
} from "../../enrichment/temporal-annotations/storage.js";
import { createDocumentTemporalProjectionTables } from "../../enrichment/temporal-projections/document-storage.js";
import { createKnowledgeTables, saveKnowledgeNode } from "../knowledge/storage.js";
import { KnowledgeDependencyReceipts } from "../knowledge/dependency-receipts.js";
import {
  getKnowledgeNode,
  getKnowledgeClaims,
  getKnowledgeDependencies,
} from "../knowledge/storage-read.js";
import { createBrainSourceFence, type BrainSourceFence } from "../source-exclusion.js";
import {
  EXCLUDED_SOURCE_ERROR_CODE,
  existingPageCitations,
  fenceExcludedDocumentArguments,
  fenceReadPorts,
  fenceTemporalResult,
} from "./source-fence.js";
import type { DocRef, EventTrail, TemporalQueryResult, TrailEvent } from "@omnesis/core";
import type { SqlPort, ToolHandle, ToolPorts } from "@omnesis/agent";

let db: Database.Database;
let excluded: string[];
let fence: BrainSourceFence;
beforeEach(() => {
  db = new Database(":memory:");
  db.exec("CREATE TABLE documents(id TEXT PRIMARY KEY, source_id TEXT NOT NULL)");
  const insert = db.prepare("INSERT INTO documents VALUES(?,?)");
  insert.run("doc-session", "codex:local");
  insert.run("doc-mail", "gmail:maya@example.com");
  insert.run("doc-note", "notes");
  excluded = ["codex"];
  fence = createBrainSourceFence(db, () => excluded);
});
afterEach(() => db.close());

function ref(documentId: string, sourceId: string, extra: Partial<DocRef> = {}): DocRef {
  return { documentId, sourceId, sourceType: sourceId.split(":")[0]!, title: documentId, ...extra };
}

function event(documentId: string, sourceId: string, extra: Partial<TrailEvent> = {}): TrailEvent {
  return {
    eventId: documentId,
    at: null,
    kind: "document",
    doc: { documentId, sourceId, title: documentId },
    attachments: [],
    people: [],
    related: [],
    ...extra,
  };
}

function linkedTemporalHints() {
  db.exec(
    "CREATE TABLE open_loops(id TEXT PRIMARY KEY); CREATE TABLE open_loop_docs(loop_id TEXT,doc_id TEXT)",
  );
  createTemporalAnnotationTables(db);
  createDocumentTemporalProjectionTables(db);
  db.exec(`
    INSERT INTO open_loops VALUES ('task');
    INSERT INTO temporal_annotations(id,interval_start_ms,interval_end_ms,precision,sentence,created_by_run,created_at,updated_at)
      VALUES ('hidden',1,2,'day','Hidden deadline','run',1,1),
             ('visible',1,2,'day','Public deadline','run',1,1);
    INSERT INTO temporal_annotation_documents VALUES ('hidden','doc-note'),('visible','doc-note');
    INSERT INTO temporal_annotation_evidence(annotation_id,position,document_id,quote)
      VALUES ('hidden',0,'doc-session','Hidden'),('visible',0,'doc-mail','Public');
    INSERT INTO temporal_annotation_loops VALUES ('visible','task');
  `);
  return [
    { annotationId: "hidden", sentence: "Hidden deadline" },
    { annotationId: "visible", sentence: "Public deadline" },
  ];
}

function ports(): ToolPorts & { searchedLimits: Array<number | undefined> } {
  const searchedLimits: Array<number | undefined> = [];
  const refs = [
    ref("doc-session", "codex:local"),
    ref("doc-mail", "gmail:maya@example.com", {
      breadcrumb: [
        { documentId: "doc-session", edge: "reference" },
        { documentId: "doc-note", edge: "reference" },
      ],
      provenance: {
        summary: "Two copies",
        copies: [
          { documentId: "doc-session", sourceId: "codex:local" },
          { documentId: "doc-mail", sourceId: "gmail:maya@example.com" },
        ],
      } as NonNullable<DocRef["provenance"]>,
    }),
    ref("doc-note", "notes"),
  ];
  return {
    searchedLimits,
    search: {
      async search(input) {
        searchedLimits.push(input.limit);
        return { query: input.query, durationMs: 1, results: refs.slice(0, input.limit ?? 10) };
      },
    },
    document: {
      requiresCitationRead: true,
      async fetch(documentId) {
        const hit = refs.find((candidate) => candidate.documentId === documentId);
        return hit
          ? { ref: hit, document: { id: documentId }, neighbors: refs.filter((r) => r !== hit) }
          : null;
      },
    },
    documentByUrl: {
      async lookup(url) {
        return { url, durationMs: 1, ref: refs[0]! };
      },
    },
    trail: {
      async build(seedIds): Promise<EventTrail> {
        return {
          seeds: [...seedIds],
          events: [
            event("doc-mail", "gmail:maya@example.com", {
              attachments: [event("doc-session", "codex:local")],
              related: [
                {
                  documentId: "doc-session",
                  title: "session",
                  sourceId: "codex:local",
                  linkType: "reference",
                  direction: "out",
                },
              ],
            }),
            event("doc-session", "codex:local"),
          ],
          truncated: false,
          stats: { visited: 3, elapsedMs: 1, maxDepthReached: 1 },
        };
      },
    },
    entityContext: {
      async reap(seed) {
        return {
          seed: { kind: seed.kind, id: seed.id, label: seed.id },
          loops: [],
          documents: [
            { documentId: "doc-session" },
            { documentId: "doc-mail", sourceId: "gmail:maya@example.com" },
          ],
          people: [],
          temporalAnnotations: [],
          truncated: false,
          counts: { loops: 0, documents: 2, people: 0, temporalAnnotations: 0 },
        };
      },
    },
  };
}

describe("fenceReadPorts", () => {
  it("limits source freshness and picture origins to readable search results", async () => {
    const current = {
      sourceId: "notes",
      behind: true as const,
      lastReadStarted: "2026-06-14T10:00:00Z",
    };
    const omitted = {
      sourceId: "codex:remote",
      behind: true as const,
      notRead: ["Draft channel"],
      waitingOnDevice: 37,
    };
    const fenced = fenceReadPorts(
      {
        ...ports(),
        search: {
          search: async ({ query }) => ({
            query,
            durationMs: 1,
            totalCandidates: 18,
            sources: [omitted, current],
            ...(query === "pictures"
              ? {
                  note: "Image matches from Codex (1), Notes (1)",
                  results: [
                    ref("doc-session", "codex:local", { imageMatch: true }),
                    ref("doc-note", "notes", { imageMatch: true }),
                  ],
                }
              : { results: [] }),
          }),
        },
      },
      fence,
    );
    for (const query of ["pictures", "empty"]) {
      const hit = await fenced.search.search({ query });
      expect(hit.sources).toEqual([current]);
      expect(hit.totalCandidates).toBeUndefined();
      expect(JSON.stringify(hit)).not.toMatch(/codex|Draft channel/iu);
      if (query === "pictures") {
        expect(hit.results.map((r) => r.documentId)).toEqual(["doc-note"]);
        expect(hit.note).toContain("Notes (1)");
        expect(hit.note).toContain("cannot see them");
      } else expect(hit.note).toBeUndefined();
    }
  });

  it("checks a source excluded while waiting for search, even when no exclusion existed at launch", async () => {
    excluded = [];
    const fenced = fenceReadPorts(
      {
        ...ports(),
        search: {
          search: async ({ query }) => {
            excluded = ["notes"];
            return {
              query,
              durationMs: 1,
              results: [ref("doc-note", "notes")],
              sources: [{ sourceId: "notes", behind: true as const }],
              note: "Notes (1)",
            };
          },
        },
      },
      fence,
    );
    const hit = await fenced.search.search({ query: "studio", filters: { imagesOnly: true } });
    expect(hit.results).toHaveLength(0);
    expect(hit).not.toHaveProperty("sources");
    expect(hit).not.toHaveProperty("note");
  });

  it("checks backing evidence for inline time hints across document, person and entity reads", async () => {
    const hints = linkedTemporalHints();
    const note = ref("doc-note", "notes", { temporalAnnotations: hints });
    const mail = ref("doc-mail", "gmail:maya@example.com", { temporalAnnotations: hints });
    const fenced = fenceReadPorts(
      {
        ...ports(),
        search: { search: async ({ query }) => ({ query, durationMs: 1, results: [note, mail] }) },
        document: { fetch: async () => ({ ref: note, document: {}, neighbors: [mail] }) },
        documentByUrl: { lookup: async (url) => ({ url, durationMs: 1, ref: note }) },
        person: {
          lookup: async ({ query }) => ({
            query,
            durationMs: 1,
            results: [
              {
                canonicalId: "person",
                displayName: "Taylor",
                aliases: [],
                temporalAnnotations: hints,
              },
            ],
          }),
        },
        entityContext: {
          reap: async () => ({
            seed: null,
            loops: [],
            documents: [],
            people: [],
            temporalAnnotations: hints,
            truncated: false,
            counts: { loops: 0, documents: 0, people: 0, temporalAnnotations: 2 },
          }),
        },
      },
      fence,
    );
    const visible = { temporalAnnotations: [hints[1]] };
    expect((await fenced.search.search({ query: "plan" })).results).toMatchObject([
      visible,
      visible,
    ]);
    expect(await fenced.document.fetch("doc-note")).toMatchObject({
      ref: visible,
      neighbors: [visible],
    });
    expect((await fenced.documentByUrl!.lookup("https://example.org")).ref).toMatchObject(visible);
    expect((await fenced.person!.lookup({ query: "Taylor" })).results).toMatchObject([visible]);
    expect(await fenced.entityContext!.reap({ kind: "person", id: "person" })).toMatchObject({
      ...visible,
      counts: { temporalAnnotations: 1 },
    });
    excluded = ["open-loops"];
    expect((await fenced.document.fetch("doc-note"))?.ref.temporalAnnotations).toEqual([hints[0]]);
    excluded = [];
    expect((await fenced.document.fetch("doc-note"))?.ref.temporalAnnotations).toHaveLength(2);
  });
  it("drops excluded search hits and their nested references, over-fetching to fill the page", async () => {
    const base = ports();
    const fenced = fenceReadPorts(base, fence);
    const result = await fenced.search.search({ query: "plan", limit: 2 });
    expect(base.searchedLimits).toEqual([4]);
    expect(result.results.map((r) => r.documentId)).toEqual(["doc-mail", "doc-note"]);
    expect(result.results[0]!.breadcrumb?.map((crumb) => crumb.documentId)).toEqual(["doc-note"]);
    // Graph-context provenance touching an excluded document is dropped whole.
    expect(result.results[0]!.provenance).toBeUndefined();
  });

  it("reads an excluded document as not found and keeps its flags", async () => {
    const fenced = fenceReadPorts(ports(), fence);
    expect(fenced.document.requiresCitationRead).toBe(true);
    expect(await fenced.document.fetch("doc-session")).toBeNull();
    const mail = await fenced.document.fetch("doc-mail");
    expect(mail?.neighbors?.map((n) => n.documentId)).toEqual(["doc-note"]);
    expect((await fenced.documentByUrl!.lookup("https://example.com/a")).ref).toBeUndefined();
  });

  it("removes excluded seeds and events from a connection trace", async () => {
    const fenced = fenceReadPorts(ports(), fence);
    expect(await fenced.trail!.build(["doc-session"])).toMatchObject({ seeds: [], events: [] });
    const trail = await fenced.trail!.build(["doc-mail", "doc-session"]);
    expect(trail.events.map((e) => e.doc?.documentId)).toEqual(["doc-mail"]);
    expect(trail.events[0]!.attachments).toEqual([]);
    expect(trail.events[0]!.related).toEqual([]);
  });

  it("empties entity context seeded on an excluded document and filters the rest", async () => {
    const fenced = fenceReadPorts(ports(), fence);
    expect(await fenced.entityContext!.reap({ kind: "document", id: "doc-session" })).toMatchObject(
      { seed: null, documents: [] },
    );
    const context = await fenced.entityContext!.reap({ kind: "person", id: "person-1" });
    expect(context.documents.map((d) => d.documentId)).toEqual(["doc-mail"]);
    expect(context.counts.documents).toBe(1);
  });

  it("scopes SQL to the tables of the remaining sources", async () => {
    const scopes: Array<ReadonlySet<string>> = [];
    const unscoped: SqlPort = {
      run: async () => {
        throw new Error("unscoped port used while a source is excluded");
      },
    };
    const fenced = fenceReadPorts({ ...ports(), sql: unscoped }, fence, {
      catalogSourceIds: async () => ["codex:local", "bank:main"],
      sqlPortFor: (permitted) => {
        scopes.push(permitted);
        return { run: async (sql) => ({ sql, columns: [], rows: [], rowCount: 0 }) as never };
      },
    });
    await fenced.sql!.run("SELECT 1");
    expect(scopes.map((scope) => [...scope])).toEqual([["bank:main"]]);
  });

  it("passes everything through when nothing is excluded", async () => {
    excluded = [];
    const base = ports();
    const fenced = fenceReadPorts(base, fence);
    expect((await fenced.search.search({ query: "plan", limit: 2 })).results).toHaveLength(2);
    expect(base.searchedLimits).toEqual([2]);
    expect(await fenced.document.fetch("doc-session")).not.toBeNull();
  });
});

describe("fenceTemporalResult", () => {
  it("filters mixed-source entries before refile, review, sweep and overlap limits", () => {
    linkedTemporalHints();
    db.exec(`
      CREATE TABLE cognition_runs(id TEXT PRIMARY KEY,status TEXT);
      UPDATE temporal_annotations SET interval_start_ms=0, interval_end_ms=0 WHERE id='hidden';
      UPDATE temporal_annotation_evidence SET broken_at=1;
    `);
    expect(queryTemporalAnnotationOverlap(db, 0, 2, 1)).toMatchObject([{ id: "hidden" }]);
    expect(queryTemporalAnnotationOverlap(db, 0, 2, 1, excluded)).toMatchObject([
      { id: "visible" },
    ]);
    expect(queryTemporalAnnotationReconcileCandidates(db, 0, 2, 10, 1, excluded)).toMatchObject([
      { id: "visible" },
    ]);
    expect(listUngroundedTemporalAnnotationsForDoc(db, "doc-note", 1, excluded)).toMatchObject([
      { id: "visible" },
    ]);
    db.exec(`
      UPDATE temporal_annotations SET invalidation_cause='content_change',
        invalidated_at=CASE WHEN id='hidden' THEN 2 ELSE 1 END;
    `);
    const page = () =>
      listTemporalAnnotationsAwaitingRefile(db, "doc-note", 1, "current-run", excluded);
    expect(page()).toMatchObject([{ id: "visible" }]);
    db.exec(
      "UPDATE temporal_annotations SET refile_presented_run='current-run' WHERE id='visible'",
    );
    // A completion check must not prompt forever, or mark the hidden row presented.
    expect(page()).toEqual([]);
    excluded = [];
    expect(page()).toMatchObject([{ id: "hidden" }]);
  });

  it("drops whole interpretations of excluded evidence, including mixed-source labels", () => {
    db.exec("CREATE TABLE open_loop_docs(loop_id TEXT,doc_id TEXT)");
    createTemporalAnnotationTables(db);
    createDocumentTemporalProjectionTables(db);
    const base = {
      start: "2027-01-01",
      endExclusive: "2027-01-02",
      precision: "day",
      allDay: true,
      kind: "event",
      modality: "scheduled",
      status: "confirmed",
    } as const;
    const result = {
      type: "temporal.results",
      window: { start: "2027-01-01", endExclusive: "2027-02-01", timeZone: "UTC" },
      items: [
        {
          ...base,
          id: "projection",
          origin: "projection",
          label: "Session",
          projection: { sourceId: "codex:local", slot: "start", projectedAt: "x", revision: "1" },
        },
        {
          ...base,
          id: "mention",
          origin: "mention",
          label: "Session mention",
          mention: {
            documentId: "doc-session",
            sourceId: "codex:local",
            text: "Friday",
            relative: false,
          },
        },
        {
          ...base,
          id: "annotation",
          origin: "annotation",
          label: "Workshop",
          annotation: {
            documentIds: ["doc-session", "doc-mail"],
            personIds: [],
            loopIds: [],
            projectionIds: [],
            createdByRun: "run-1",
            revision: 1,
            createdAt: "x",
            updatedAt: "x",
          },
        },
      ],
      summary: { anchored: 3, spanning: 0 },
      coverage: {
        projectionSources: [
          { sourceId: "codex:local", slots: [] },
          { sourceId: "calendar:maya@example.com", slots: [] },
        ],
        specialistSources: [],
        annotations: { selective: true },
      },
      truncated: false,
    } as unknown as TemporalQueryResult;
    const fenced = fenceTemporalResult(result, fence);
    expect(fenced.items).toEqual([]);
    expect(fenced.summary).toEqual({ anchored: 0, spanning: 0 });
    expect(() =>
      fenceTemporalResult({ ...result, truncated: true, nextCursor: "hidden" }, fence),
    ).toThrow("Temporal visibility changed during pagination");
    result.items[2]!.annotation!.documentIds = ["doc-mail"];
    expect(fenceTemporalResult(result, fence).items.map((item) => item.id)).toEqual(["annotation"]);
    expect(fenced.coverage.projectionSources.map((s) => s.sourceId)).toEqual([
      "calendar:maya@example.com",
    ]);
  });
});

function insertNote() {
  db.prepare("INSERT INTO documents VALUES('doc-other','codex:workstation')").run();
}

describe("fenceExcludedDocumentArguments", () => {
  const calls: unknown[] = [];
  const tool: ToolHandle = {
    name: "annotate_durable",
    description: "test",
    schema: z.unknown(),
    mutates: true,
    async invoke(args) {
      calls.push(args);
      return { kind: "structured", resultType: "ok", data: {} } as never;
    },
  };
  beforeEach(() => {
    calls.length = 0;
  });

  it.each([
    [{ docId: "doc-session", quote: "x" }],
    [{ evidence: [{ docId: "doc-mail" }, { docId: "doc-session" }] }],
    [{ docs: ["doc-mail", "doc-session"] }],
    [{ node: { inputVersions: { "source:doc-session": "v1" } } }],
    [{ markdown: '<claim id="a" refs="source:doc-session#evidence:e1">Fact.</claim>' }],
    [{ id: "source:doc-session", inputFingerprint: "f" }],
  ])("refuses a call naming an excluded document: %j", async (args) => {
    const [fenced] = fenceExcludedDocumentArguments([tool], fence);
    expect(fenced!.mutates).toBe(true);
    const result = await fenced!.invoke(args, {} as never);
    expect(result).toMatchObject({ kind: "error", code: EXCLUDED_SOURCE_ERROR_CODE });
    expect((result as { message: string }).message).toContain("doc-session");
    expect(calls).toEqual([]);
  });

  it("refuses arguments too large or too deep to check", async () => {
    const [fenced] = fenceExcludedDocumentArguments([tool], fence);
    let deep: unknown = "doc-mail";
    for (let i = 0; i < 20; i++) deep = [deep];
    expect(await fenced!.invoke({ docs: deep }, {} as never)).toMatchObject({
      code: EXCLUDED_SOURCE_ERROR_CODE,
    });
    const many = Array.from({ length: 5000 }, (_, i) => `doc-${i}`);
    expect(await fenced!.invoke({ docs: many }, {} as never)).toMatchObject({
      code: EXCLUDED_SOURCE_ERROR_CODE,
    });
    expect(calls).toEqual([]);
  });

  it("lets a call carry citations its target already rests on, but no new one", async () => {
    let added = new Set<string>();
    const [fenced] = fenceExcludedDocumentArguments([tool], fence, () => ({
      kept: new Set(["doc-session"]),
      added,
    }));
    await fenced!.invoke({ markdown: 'refs="source:doc-session"' }, {} as never);
    expect(calls).toHaveLength(1);
    insertNote();
    expect(
      await fenced!.invoke({ markdown: 'refs="source:doc-session source:doc-other"' }, {} as never),
    ).toMatchObject({ code: EXCLUDED_SOURCE_ERROR_CODE });
    // A citation the call adds is refused even when its arguments never name it.
    added = new Set(["doc-other"]);
    expect(await fenced!.invoke({ markdown: "unrelated" }, {} as never)).toMatchObject({
      code: EXCLUDED_SOURCE_ERROR_CODE,
      message: expect.stringContaining("doc-other"),
    });
    expect(calls).toHaveLength(1);
  });

  it("runs a call that names only other documents, and any call once the exclusion is lifted", async () => {
    const [fenced] = fenceExcludedDocumentArguments([tool], fence);
    await fenced!.invoke({ docId: "doc-mail", quote: "open source: notes" }, {} as never);
    excluded = [];
    await fenced!.invoke({ docId: "doc-session" }, {} as never);
    expect(calls).toHaveLength(2);
  });
});

describe("existingPageCitations", () => {
  const PAGE = [
    '<claim id="a" refs="source:doc-session">',
    "## Sessions",
    "",
    "Planning sessions run on Tuesdays.",
    "</claim>",
    "",
    '<claim id="m" refs="source:doc-mail">',
    "## Mail",
    "",
    "The newsletter goes out monthly.",
    "</claim>",
    "",
  ].join("\n");
  const invoked: unknown[] = [];
  let receipts: KnowledgeDependencyReceipts;
  const handle = (name: string): ToolHandle => ({
    name,
    description: "test",
    schema: z.unknown(),
    mutates: true,
    async invoke(args) {
      invoked.push(args);
      return { kind: "structured", resultType: "ok", data: {} } as never;
    },
  });
  const fenced = (name: "knowledge_save" | "knowledge_edit") =>
    fenceExcludedDocumentArguments([handle(name)], fence, existingPageCitations(db, receipts))[0]!;
  const edit = (edits: unknown[], extra: Record<string, unknown> = {}) =>
    fenced("knowledge_edit").invoke(
      { node: { id: "page", expectedRevision: 1, edits, ...extra } },
      {} as never,
    );
  const save = (markdown: string, extra: Record<string, unknown> = {}) =>
    fenced("knowledge_save").invoke(
      {
        node: { id: "page", kind: "wiki", title: "Page", expectedRevision: 1, markdown, ...extra },
      },
      {} as never,
    );
  const refused = { kind: "error", code: EXCLUDED_SOURCE_ERROR_CODE };

  beforeEach(() => {
    invoked.length = 0;
    db.exec("ALTER TABLE documents ADD COLUMN content_hash TEXT NOT NULL DEFAULT 'v1'");
    createKnowledgeTables(db);
    // The page was written while nothing was excluded.
    saveKnowledgeNode(
      db,
      {
        id: "page",
        kind: "wiki",
        title: "Page",
        expectedRevision: 0,
        markdown: PAGE,
        inputVersions: { "source:doc-session": "v1", "source:doc-mail": "v1" },
      },
      1,
    );
    receipts = new KnowledgeDependencyReceipts();
    receipts.rememberEditing({
      node: { ...getKnowledgeNode(db, "page")!, claims: getKnowledgeClaims(db, "page") },
      dependencies: getKnowledgeDependencies(db, "page"),
    });
  });

  it("never substitutes the latest database revision for a missing or stale editing read", async () => {
    const omitted = { expectedRevision: undefined, inputVersions: { "source:doc-session": "v1" } };
    expect(await edit([], omitted)).toMatchObject({ kind: "structured" });
    db.prepare("UPDATE knowledge_nodes SET revision=2 WHERE id='page'").run();
    expect(await edit([], omitted)).toMatchObject(refused);
    expect(await edit([], { ...omitted, expectedRevision: 2 })).toMatchObject(refused);
    receipts = new KnowledgeDependencyReceipts();
    expect(await edit([], omitted)).toMatchObject(refused);
    expect(invoked).toHaveLength(1);
  });

  it("lets a call carry a claim on an excluded document through unchanged", async () => {
    const changedMail = PAGE.replace("monthly", "weekly");
    expect(await save(changedMail)).toMatchObject({ kind: "structured" });
    expect(await edit([{ op: "replace_text", old: "monthly", new: "weekly" }])).toMatchObject({
      kind: "structured",
    });
    // Naming the document in an edit that leaves its claim as it is is no new citation.
    expect(
      await edit([
        {
          op: "replace_text",
          old: '<claim id="m" refs="source:doc-mail">',
          new: '<claim id="m" refs="source:doc-mail source:doc-note">',
        },
      ]),
    ).toMatchObject({ kind: "structured" });
    expect(invoked).toHaveLength(3);
  });

  it("refuses a new claim citing an excluded document the page already cites", async () => {
    const result = await edit([
      {
        op: "insert_section",
        at: "end",
        markdown:
          '<claim id="b" refs="source:doc-session">\n## Agenda\n\nAgendas go out a day ahead.\n</claim>\n',
      },
    ]);
    expect(result).toMatchObject({ ...refused, message: expect.stringContaining("doc-session") });
    expect(
      await save(
        `${PAGE}\n<claim id="b" refs="source:doc-session">\n## Agenda\n\nAgendas go out a day ahead.\n</claim>\n`,
      ),
    ).toMatchObject(refused);
    expect(invoked).toEqual([]);
  });

  it("refuses a change to a claim that cites an excluded document, named in the call or not", async () => {
    expect(
      await edit([{ op: "replace_text", old: "on Tuesdays", new: "on Wednesdays" }]),
    ).toMatchObject({ ...refused, message: expect.stringContaining("doc-session") });
    expect(
      await save(
        PAGE.replace('refs="source:doc-session"', 'refs="source:doc-session source:doc-mail"'),
      ),
    ).toMatchObject(refused);
    expect(
      await save(PAGE, { claims: [{ id: "a", relations: { "source:doc-session": "context" } }] }),
    ).toMatchObject(refused);
    expect(await save(PAGE, { claims: [{ id: "a", modality: "observation" }] })).toMatchObject({
      kind: "structured",
    });
    expect(invoked).toHaveLength(1);
  });

  it("carries nothing through for a stale revision, a new page or another tool", async () => {
    expect(await save(PAGE, { expectedRevision: 0 })).toMatchObject(refused);
    expect(
      await fenced("knowledge_save").invoke(
        {
          node: { id: "other", kind: "wiki", title: "Other", expectedRevision: 0, markdown: PAGE },
        },
        {} as never,
      ),
    ).toMatchObject(refused);
    const [annotate] = fenceExcludedDocumentArguments(
      [handle("annotate_durable")],
      fence,
      existingPageCitations(db, receipts),
    );
    expect(
      await annotate!.invoke({ node: { id: "page" }, docId: "doc-session" }, {} as never),
    ).toMatchObject(refused);
    expect(invoked).toEqual([]);
  });
});
