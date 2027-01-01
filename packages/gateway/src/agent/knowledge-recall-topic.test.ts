// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { expect, it, onTestFinished, vi } from "vitest";
import { CitationReads, type SearchPort, type ToolContext } from "@omnesis/agent";
import { createFetchManyTool } from "@omnesis/agent/src/tools/fetch-many.js";
import { CONTEXTUAL_VERIFIER } from "../brain/knowledge/claim-context.js";
import { prepareKnowledgeCues, publishKnowledgeCues } from "../brain/knowledge/cue-index.js";
import { buildKnowledgeDocumentInput } from "../brain/knowledge/mirror.js";
import {
  originalSnapshot,
  relatedOriginals,
  type RelatedOriginals,
} from "../brain/knowledge/related-originals.js";
import { KNOWLEDGE_PROVIDER_ID, KNOWLEDGE_SOURCE_ID } from "../brain/knowledge/source-meta.js";
import { readKnowledgeSourceRevision } from "../brain/knowledge/source-revision.js";
import { recordKnowledgeDiscoveryTargets } from "../brain/knowledge/work-lifecycle.js";
import { saveKnowledgeNode } from "../brain/knowledge/storage.js";
import { LEDGERS, ledgerScans, recordStatements } from "../brain/knowledge/test-utils.js";
import { topicCurrent, topicRoute } from "../brain/knowledge/topic-originals.js";
import { createFreshTestMemoryDatabase } from "../testing/fresh-database.js";
import { recallDocuments, recallTool } from "./knowledge-recall.js";
import { createGatewayDocumentPort, createGatewaySearchPort } from "./ports.js";

const ctx: ToolContext = { sessionId: "owner", messageId: "turn", caller: { kind: "operator" } };
const question = "Which pulley lifts the cobalt curtain for the puppet show?";
const request = { question };
const direct = ["theatre", "poster", "seating", "lights", "radio", "journal"];
const expanded = [...direct.slice(0, 5), "pulley"];

function rig() {
  const db = createFreshTestMemoryDatabase();
  onTestFinished(() => {
    db.close();
  });
  const put = db.prepare(
    `INSERT INTO documents
      (id,provider_id,source_id,external_id,title,content,content_hash,metadata,
      source_created_at,source_updated_at,ingested_at,updated_at)
      VALUES(?,?,?,?,?,?,'v1',?,'2026-04-15','2026-04-15','2026-04-15','2026-04-15')`,
  );
  const originals = [
    ["theatre", "Cobalt curtain puppet show", "The opening requires a sky blue backdrop."],
    ["poster", "Posters", "Print ten more sheets."],
    ["seating", "Seating", "The audience sits outside."],
    ["lights", "Workshop", "The right glow."],
    ["radio", "Sound check", "The rehearsal was quiet."],
    ["journal", "Theatre review", "A fine opening."],
    ["pulley", "Packing list", "Use the left pulley with its amber handle to lift the curtain."],
    ["helper", "Stage", "Wear gloves when folding props."],
  ] as const;
  for (const [id, title, text] of originals)
    put.run(id, "synthetic", "synthetic:stories", id, title, text, "{}");
  const facts = [
    ["theatre", "The cobalt curtain belongs to the puppet show."],
    ["pulley", "A pulley with an amber handle lifts the curtain."],
    ["helper", "Wear gloves while folding props."],
  ] as const;
  function publish(id: string, claims: readonly (readonly [string, string])[] = facts) {
    const node = saveKnowledgeNode(
      db,
      {
        id,
        kind: "wiki",
        title: "Backstage notes",
        markdown: claims
          .map(([doc, text], i) => `<claim id="fact-${i}" refs="source:${doc}">${text}</claim>`)
          .join("\n\n"),
        expectedRevision: 0,
        inputVersions: Object.fromEntries(claims.map(([doc]) => ["source:" + doc, "v1"])),
      },
      10,
    ).node;
    db.prepare(
      "UPDATE knowledge_claims SET verification='verified',verifier=? WHERE node_id=?",
    ).run(CONTEXTUAL_VERIFIER, id);
    const page = buildKnowledgeDocumentInput(node);
    put.run(
      "mirror-" + id,
      KNOWLEDGE_PROVIDER_ID,
      KNOWLEDGE_SOURCE_ID,
      id,
      node.title,
      page.content,
      JSON.stringify(page.metadata),
    );
    publishKnowledgeCues(db, prepareKnowledgeCues(db));
  }
  publish("stage");
  const hits: { documentId: string; title: string; sourceId: string; sourceType: string }[] =
    originals.map(([documentId, title]) => ({
      documentId,
      title,
      sourceId: "synthetic:stories",
      sourceType: "synthetic",
    }));
  const port: SearchPort = {
    search: vi.fn(async ({ query }) => ({ query, durationMs: 0, results: hits.slice(0, 6) })),
    originalSnapshot: (ids) => originalSnapshot(db, ids),
    recallPageCurrent: vi.fn((from, id, revision, candidate) =>
      topicCurrent(db, from, id, revision, candidate),
    ),
    originalPreviews: (h) => [...h],
  };
  const related: RelatedOriginals = vi.fn(async (ids, focus, signal) =>
    relatedOriginals(db, ids, focus, () => signal.throwIfAborted()),
  );
  const reads = new CitationReads();
  const fetch = createFetchManyTool({ port: createGatewayDocumentPort(db), citationReads: reads });
  const tool = recallTool(port, fetch, () => true, related, Date.now, reads);
  const choose = (args: Parameters<typeof recallDocuments>[1] = request) =>
    recallDocuments(port, args, ctx, () => true, related);
  return { db, hits, port, related, reads, fetch, tool, choose, publish };
}

it("finds one more original through the winning subject without reading or citing a page", async () => {
  const { db, port, related, tool, reads } = rig();
  const trace = recordStatements(db);
  const result = await tool.invoke(request, ctx);
  trace.stop();
  expect(port.search).toHaveBeenCalledTimes(1);
  expect(related).toHaveBeenCalledTimes(1);
  expect(result).toMatchObject({
    kind: "document.batch",
    items: expanded.map((documentId) => ({ kind: "document", ref: { documentId } })),
  });
  expect(JSON.stringify(result)).toContain("left pulley");
  expect(JSON.stringify(result)).not.toMatch(
    /Backstage notes|mirror-stage|fact-1|folding props|topic:/,
  );
  expect(
    reads
      .snapshot(ctx)
      .map((r) => r.documentId)
      .sort(),
  ).toEqual([...expanded].sort());
  expect(port.recallPageCurrent).toHaveBeenCalledWith("theatre", "stage", 1, "pulley");
  expect(
    ledgerScans(db, trace.statements, [...LEDGERS, "knowledge_claims", "knowledge_routing_hints"]),
  ).toEqual([]);
});

it("requires two independently matching claims, one on the first hit", async () => {
  const { db, publish } = rig();
  const route = (q: string, id = "theatre") => topicRoute(db, id, q, Date.now());
  expect(route(question)?.strong).toContain("pulley");
  expect(route("Which pulley for cobalt?")).toBeUndefined();
  expect(route("Which pulley lifts my props?")).toBeUndefined();
  expect(route(question, "helper")).toBeUndefined();
  publish("other");
  expect(route(question)).toBeUndefined();
});

it("leaves narrower, multi-search, survey, preview and code requests alone", async () => {
  const { port, choose } = rig();
  for (const args of [
    { question, limit: 5 },
    { question, subjects: ["stage"] },
    { question, survey: true },
    { question, includeLeads: true },
    { question, alreadyRead: ["radio"] },
    { question: question + " AB-4781" },
  ]) {
    await choose(args);
    expect(port.recallPageCurrent).not.toHaveBeenCalled();
  }
});

it("does not demote a direct source when the strong hit already fits", async () => {
  const { hits, choose, port } = rig();
  hits.splice(5, 1);
  expect((await choose()).ids).toEqual(expanded);
  expect(port.recallPageCurrent).not.toHaveBeenCalled();
});

it("keeps a strong sixth original when a second page match is missing", async () => {
  const { db, hits, choose } = rig();
  hits.splice(5, 1);
  const both = question + " Who needs gloves for folding props?";
  expect(topicRoute(db, "theatre", both, Date.now())?.strong.sort()).toEqual(["helper", "pulley"]);
  expect((await choose({ question: both })).ids).toEqual([
    ...direct.slice(0, 4),
    "pulley",
    "helper",
  ]);
  hits[4]!.title = "Radio PP-73821";
  expect((await choose({ question: both })).ids).toEqual(expanded);
});

it("does not bring back a repeated passage by a different ID through a page", async () => {
  const { db, port, hits, choose } = rig();
  const text = "Use the left pulley with its amber handle to lift the curtain.";
  db.prepare("UPDATE documents SET title='Packing list', content=? WHERE id='journal'").run(text);
  const batch = hits
    .slice(0, 7)
    .map((ref, i) => (i < 5 ? ref : { ...ref, title: "Packing list", snippet: text }));
  port.search = vi.fn(async ({ query }) => ({ query, durationMs: 0, results: batch }));
  expect((await choose()).ids.toSorted()).toEqual(direct.toSorted());
  expect(port.recallPageCurrent).not.toHaveBeenCalled();
});

it("does not replace reference codes or an original supplying a direct match", async () => {
  const { hits, choose } = rig();
  hits[4]!.title = "Index PP-73821";
  hits[5]!.title = "Register VH-39643";
  expect((await choose()).ids).toEqual(direct);
});

it("offers the page check only to unrestricted owner recall with knowledge reads enabled", () => {
  const { db } = rig();
  const pipeline = {} as Parameters<typeof createGatewaySearchPort>[0];
  const granted = {} as NonNullable<Parameters<typeof createGatewaySearchPort>[3]>;
  expect(
    createGatewaySearchPort(pipeline, undefined, db, granted).recallPageCurrent,
  ).toBeUndefined();
  expect(
    createGatewaySearchPort(pipeline, undefined, db, undefined, false).recallPageCurrent,
  ).toBeUndefined();
  const check = createGatewaySearchPort(pipeline, undefined, db).recallPageCurrent!;
  expect(check("theatre", "stage", 1, "pulley")).toBe(true);
  expect(check("theatre", "stage", 1, "radio")).toBe(false);
  expect(check("theatre", "stage", 1, "theatre")).toBe(false);
  expect(check("theatre", "stage", 2, "pulley")).toBe(false);
  expect(check("theatre", "other", 1, "pulley")).toBe(false);
});

it.each([
  "INSERT INTO knowledge_node_tombstones VALUES('stage',20)",
  "INSERT INTO knowledge_cue_pending(node_id) VALUES('stage')",
  "DELETE FROM documents WHERE id='helper'",
  "DELETE FROM documents WHERE id='mirror-stage'",
  "UPDATE documents SET metadata='{}' WHERE id='mirror-stage'",
  "UPDATE documents SET content_hash='v2' WHERE id='helper'",
  "UPDATE documents SET title='Other props' WHERE id='helper'",
  "UPDATE documents SET metadata=json_set(metadata,'$.extra.knowledgeRevision',0) WHERE id='mirror-stage'",
  "UPDATE knowledge_nodes SET validity='stale'",
  "UPDATE knowledge_nodes SET fields_json='{\"withdrawn\":true}'",
  "UPDATE knowledge_claims SET verifier='previous' WHERE id='fact-2'",
  "UPDATE knowledge_claims SET verification='unverified' WHERE id='fact-2'",
  "UPDATE knowledge_claims SET attribution='reported' WHERE id='fact-2'",
  "UPDATE knowledge_claims SET valid_from='2026-01-01' WHERE id='fact-2'",
  "UPDATE knowledge_dependencies SET target_id='theatre',ref='source:theatre' WHERE claim_id='fact-2'",
])("ignores a proposed route after a change before selection (%s)", async (sql) => {
  const { db, port, related } = rig();
  const proposal = await related(
    direct.slice(0, 3),
    { question, at: Date.now(), direct: { candidates: direct, topic: true } },
    new AbortController().signal,
  );
  expect(proposal).toMatchObject([{ edge: "topic" }]);
  db.exec(sql);
  const selection = await recallDocuments(
    port,
    request,
    ctx,
    () => true,
    async () => proposal,
  );
  expect(selection.ids).toEqual(direct);
});

it.each(["fetch", "publication"])(
  "revokes all receipts when another fact loses proof at %s",
  async (when) => {
    const { db, port, fetch, related, reads } = rig();
    const change = () =>
      db.exec("UPDATE knowledge_claims SET verification='unverified' WHERE id='fact-2'");
    const publication: NonNullable<ToolContext["citationPublication"]> = {};
    const invoke = fetch.invoke.bind(fetch);
    const tool = recallTool(
      port,
      {
        ...fetch,
        async invoke(args, turn) {
          const result = await invoke(args, turn);
          if (when === "fetch") change();
          return result;
        },
      },
      () => true,
      related,
      Date.now,
      reads,
    );
    const result = await tool.invoke(request, { ...ctx, citationPublication: publication });
    if (when === "publication") {
      expect(result.kind).toBe("document.batch");
      change();
    }
    expect(when === "fetch" ? result : publication.check?.()).toMatchObject({
      kind: "error",
      code: "recall_unavailable",
    });
    expect(reads.snapshot(ctx)).toEqual([]);
  },
);

it("keeps the ordinary batch if metadata alone pushes a proposed read over the limit", async () => {
  const { db, port, related } = rig();
  db.prepare("UPDATE documents SET content=? WHERE id='pulley'").run(
    "é".repeat((128 * 1024 - Buffer.byteLength("Packing list{}")) / 2),
  );
  const proposal = await related(
    direct.slice(0, 3),
    { question, at: Date.now(), direct: { candidates: direct, topic: true } },
    new AbortController().signal,
  );
  expect(proposal).toMatchObject([{ edge: "topic" }]);
  db.exec(
    "UPDATE documents SET metadata=json_set(metadata, '$.extra.tag','new') WHERE id='pulley'",
  );
  const selection = await recallDocuments(
    port,
    request,
    ctx,
    () => true,
    async () => proposal,
  );
  expect(selection.ids).toEqual(direct);
});

it("keeps the sixth original when a proposed replacement would require an explicit read", async () => {
  const { db, choose } = rig();
  // SQLite counts stored bytes including title and metadata, not UTF-16 characters.
  const resize = (bytes: number) =>
    db.prepare("UPDATE documents SET content=? WHERE id='pulley'").run("é".repeat(bytes / 2));
  const capacity = 128 * 1024 - Buffer.byteLength("Packing list{}");
  resize(capacity);
  expect((await choose()).ids).toEqual(expanded);
  resize(capacity + 2);
  expect((await choose()).ids).toEqual(direct);
});

it("does not use a challenged page to displace the correction, including while publishing", async () => {
  const { db, tool, choose, reads } = rig();
  const route = (sourceId: string) =>
    recordKnowledgeDiscoveryTargets(
      db,
      {
        sourceId,
        sourceRevision: readKnowledgeSourceRevision(db, sourceId)!,
        nodeIds: ["stage"],
        routes: [
          {
            nodeId: "stage",
            claimId: "fact-1",
            kind: "wiki",
            revision: 1,
            reason: "linked_evidence",
          },
        ],
      },
      20,
    );
  route("pulley");
  const publication: NonNullable<ToolContext["citationPublication"]> = {};
  const result = await tool.invoke(request, { ...ctx, citationPublication: publication });
  expect(result).toMatchObject({
    kind: "document.batch",
    items: expanded.map((documentId) => ({ ref: { documentId } })),
  });
  route("journal");
  expect((await choose()).ids).toEqual(direct);
  expect(publication.check?.()).toMatchObject({ kind: "error", code: "recall_unavailable" });
  expect(reads.snapshot(ctx)).toEqual([]);
  db.exec("UPDATE documents SET content_hash='new' WHERE id='journal'");
  expect((await choose()).ids).toEqual(expanded);
  db.exec("UPDATE documents SET content_hash='v1' WHERE id='journal'");
  // Reverting the body is a third generation. It has to be routed again.
  expect(readKnowledgeSourceRevision(db, "journal")).not.toBe("v1");
  expect((await choose()).ids).toEqual(expanded);
  route("journal");
  expect((await choose()).ids).toEqual(direct);
});

it("keeps the ordinary result when the unresolved history is too large to check", async () => {
  const { db, choose } = rig();
  for (let n = 0; n < 25; n++) {
    recordKnowledgeDiscoveryTargets(
      db,
      {
        sourceId: "journal",
        sourceRevision: readKnowledgeSourceRevision(db, "journal")!,
        nodeIds: ["stage"],
        routes: [
          {
            nodeId: "stage",
            claimId: "fact-0",
            kind: "wiki",
            revision: 1,
            reason: "open_question",
          },
        ],
      },
      30 + n,
    );
    db.prepare("UPDATE documents SET content_hash=? WHERE id='journal'").run("edition-" + n);
    if (n === 23) expect((await choose()).ids).toEqual(expanded);
  }
  expect((await choose()).ids).toEqual(direct);
});
