// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { CodexReadDeliveries } from "@omnesis/agent/src/codex-app-server-reads.js";
import { createLogger } from "@omnesis/core";
import { insertTemporalAnnotation } from "../../enrichment/temporal-annotations/storage.js";
import { setLabFlag } from "../../lab/store.js";
import { createFreshTestMemoryDatabase } from "../../testing/fresh-database.js";
import { directWriteGate } from "../../write-gate.js";
import { resolveBrainSettings } from "../config.js";
import { knowledgeHash } from "../knowledge/storage-validation.js";
import { createCognitionRuntime, type CognitionRuntimeDeps } from "../runtime/runtime.js";
import { createObservation, transitionObservation } from "../storage/observations.js";
import { createOpenLoop } from "../storage/open-loops.js";
import type { ClaimedCognitionRun } from "../storage/types.js";
import type Database from "better-sqlite3";

const NOW = Date.parse("2026-07-02T10:00:00.000Z");
let db: Database.Database;

beforeEach(() => {
  vi.stubEnv("OMNESIS_EXPERIMENTAL", "1");
  db = createFreshTestMemoryDatabase();
  setLabFlag(db, "tasks", true);
});

afterEach(() => {
  db.close();
  vi.unstubAllEnvs();
});

async function overlapTools() {
  const createdByRun = "seed";
  const articles = ["The recital starts at eleven.", "The reading starts at eleven."];
  const temporalAnnotationIds = ["ta_recital", "ta_reading"];
  const temporalVersions = [1, 1];
  createOpenLoop(
    db,
    { id: "program", title: "Print programs", confidence: 0.9, importance: 0.5, createdByRun },
    NOW,
  );
  const documents = articles.map((quote, i) => {
    const documentId = "source_" + i;
    db.prepare(
      `INSERT INTO documents (id,provider_id,source_id,external_id,title,content,content_hash,metadata,source_created_at,source_updated_at,ingested_at,updated_at)
      VALUES (?, 'fixture','bookings',?,?,?,?,'{}',?,?,?,?)`,
    ).run(documentId, documentId, quote, quote, documentId, NOW, NOW, NOW, NOW);
    insertTemporalAnnotation(
      db,
      {
        id: temporalAnnotationIds[i]!,
        intervalStartMs: NOW + 3_600_000,
        intervalEndMs: NOW + 7_200_000,
        precision: "range",
        kind: "appointment",
        canonical: null,
        sentence: quote,
        createdByRun,
        documentIds: [documentId],
        loopIds: i ? [] : ["program"],
      },
      NOW,
    );
    return { documentId };
  });
  const brain = await createCognitionRuntime({
    db,
    writeGate: directWriteGate(db),
    searchPipeline: {
      search: vi.fn().mockResolvedValue({ results: [], timing: { totalMs: 0 } }),
    } as unknown as CognitionRuntimeDeps["searchPipeline"],
    syncStatus: { get: () => undefined } as unknown as CognitionRuntimeDeps["syncStatus"],
    analyticsDb: {
      getTemporalProjectionCoverage: () => Promise.resolve([]),
      getTemporalSpecialistSources: () => Promise.resolve([]),
    } as unknown as CognitionRuntimeDeps["analyticsDb"],
    getSettings: () => resolveBrainSettings({ excludedSources: ["offlimits"] }),
    clock: () => NOW,
    log: createLogger("test"),
  });
  const payload = { focus: "collision", temporalAnnotationIds, temporalVersions };
  const run: ClaimedCognitionRun = {
    id: "review",
    kind: "synthesis",
    payload,
    payloadJson: JSON.stringify(payload),
    attempts: 1,
  };
  const tools = brain.buildTools(run);
  const tool = (name: string) => tools.find((t) => t.name === name)!;
  const context = { sessionId: "review", messageId: "review" };
  await tool("temporal_query").invoke(
    { from: "2026-07-02", timeZone: "UTC", origins: ["annotation"] },
    context,
  );
  await tool("open_loop_search").invoke({ query: "recital" }, context);
  expect(await tool("fetch_many").invoke({ documents }, context)).toMatchObject({
    items: [{ kind: "document" }, { kind: "document" }],
  });
  const list = tool("observation_list");
  const page = async (cursor?: string) => {
    const deliveries = new CodexReadDeliveries();
    const call = deliveries.begin("call", list.name);
    const result = await list.invoke(cursor ? { cursor } : {}, { ...context, ...call.hooks });
    const { text } = call.serialize(result, undefined);
    expect(text).toBe(JSON.stringify(result));
    if (result.kind !== "structured") throw new Error(JSON.stringify(result));
    const data = result.data as {
      observations: { id: string }[];
      recentlyShipped: { id: string }[];
      nextCursor: string | null;
    };
    return {
      ...data,
      deliver: () => {
        deliveries.acknowledge("call", {
          tool: list.name,
          success: true,
          status: "completed",
          contentItems: [{ type: "inputText", text }],
        });
        deliveries.advance(true);
      },
    };
  };
  return {
    page,
    pairId: "obs_overlap_" + knowledgeHash([temporalAnnotationIds, temporalVersions]),
    continueWith: (cursor?: string) => list.invoke({ cursor }, context),
    rebuild: () => brain.buildTools(run).map((handle) => handle.name),
    validate: () =>
      brain.validateRun!(run, {
        modelId: "scripted",
        temporalReview: { outcome: "duplicate", observationAttempted: false },
      }),
    note: () =>
      tool("observation_note").invoke(
        {
          summary: "Choose the recital or the reading.",
          citations: documents.map((d) => d.documentId),
          claims: articles.map((quote, i) => ({ docId: documents[i]!.documentId, quote })),
          annotationDependencies: [],
        },
        context,
      ),
  };
}

test("the overlap duplicate check reaches the pair and its evidence beyond the general observation window", async () => {
  const review = await overlapTools();
  const createdByRun = "seed";
  db.transaction(() => {
    for (let i = 0; i < 510; i++)
      createObservation(
        db,
        { id: "other_" + i, createdByRun, summary: "Unrelated entry" },
        NOW - 1,
      );
  })();
  createObservation(db, { id: review.pairId, createdByRun, summary: "The events overlap." }, NOW);
  createObservation(
    db,
    { id: "linked", createdByRun, summary: "Print the programs.", relatedLoopIds: ["program"] },
    NOW,
  );
  createObservation(
    db,
    { id: "sent", createdByRun, summary: "Check the reading time.", citations: ["source_1"] },
    NOW - 100,
  );
  transitionObservation(
    db,
    "sent",
    { state: "shipped", shipped: { conversationId: "thread", messageId: "message" } },
    NOW - 50,
  );
  // Fifty newer shipments must not displace an older, still relevant one.
  for (let i = 0; i < 50; i++) {
    const id = "other_" + i;
    transitionObservation(
      db,
      id,
      { state: "shipped", shipped: { conversationId: "thread", messageId: id } },
      NOW,
    );
  }
  db.prepare(
    `INSERT INTO documents (id,provider_id,source_id,external_id,title,content,content_hash,metadata,source_created_at,source_updated_at,ingested_at,updated_at)
    VALUES ('hidden','fixture','offlimits','hidden','Private','Private','hash','{}',?,?,?,?)`,
  ).run(NOW, NOW, NOW, NOW);
  createObservation(
    db,
    { id: "restricted", createdByRun, summary: "Private", citations: ["source_0", "hidden"] },
    NOW,
  );
  createObservation(
    db,
    { id: "superseded", createdByRun, summary: "Old reading time.", citations: ["source_1"] },
    NOW,
  );
  db.prepare(
    "UPDATE observation_citations SET source_generation=-1 WHERE observation_id='superseded'",
  ).run();
  const result = await review.page();
  expect(result).toMatchObject({
    observations: [{ id: review.pairId, samePair: true }, { id: "linked" }],
    recentlyShipped: [{ id: "sent" }],
    nextCursor: null,
  });
  expect(await review.validate()).toMatch(/duplicate check/);
  result.deliver();
  expect(await review.validate()).toBeNull();
});

test("only a delivered sequence of complete overlap pages authorizes an observation", async () => {
  const review = await overlapTools();
  const ids = Array.from({ length: 42 }, (_, i) => "reference_" + i);
  for (const id of ids)
    createObservation(
      db,
      {
        id,
        createdByRun: "seed",
        summary: '"'.repeat(280),
        why: "Details".repeat(50),
        citations: ["source_0"],
      },
      NOW,
    );
  const initial = await review.page();
  expect(initial.nextCursor).toBeTruthy();
  expect(await review.continueWith(initial.nextCursor!)).toMatchObject({
    code: "revision_conflict",
  });
  initial.deliver();
  expect(await review.validate()).toMatch(/duplicate check/);
  db.prepare("UPDATE observations SET summary='The start time changed.' WHERE id=?").run(ids[0]!);
  expect(await review.continueWith(initial.nextCursor!)).toMatchObject({
    code: "revision_conflict",
  });
  const seen: string[] = [];
  let cursor: string | undefined;
  do {
    const result = await review.page(cursor);
    expect(result.observations.length).toBeGreaterThan(0);
    seen.push(...result.observations.map((o) => o.id));
    expect(await review.note()).toMatchObject({ code: "source_read_required" });
    result.deliver();
    cursor = result.nextCursor ?? undefined;
  } while (cursor && seen.length < ids.length);
  expect(cursor).toBeUndefined();
  expect(seen.sort()).toEqual(ids.sort());
  expect(await review.note()).toMatchObject({ resultType: "observation.noted" });
});

test("an observation added before the empty page is acknowledged requires a fresh duplicate check", async () => {
  const review = await overlapTools();
  const stale = await review.page();
  expect(stale).toMatchObject({ observations: [], recentlyShipped: [], nextCursor: null });
  createObservation(
    db,
    {
      id: "late",
      summary: "The recital time is changing.",
      createdByRun: "other",
      citations: ["source_0"],
    },
    NOW,
  );
  stale.deliver();
  expect(await review.validate()).toMatch(/duplicate check/);
  const fresh = await review.page();
  expect(fresh.observations).toMatchObject([{ id: "late" }]);
  fresh.deliver();
  expect(await review.validate()).toBeNull();
});

test("a Tasks opt-out stops the active list and removes the duplicate tools from the next review", async () => {
  const review = await overlapTools();
  setLabFlag(db, "tasks", false);
  expect(await review.continueWith()).toMatchObject({ kind: "error", code: "revision_conflict" });
  expect(review.rebuild().filter((name) => name.startsWith("observation_"))).toEqual([]);
});
