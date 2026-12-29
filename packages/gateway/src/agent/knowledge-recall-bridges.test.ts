// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { expect, it, onTestFinished, vi } from "vitest";
import { CitationReads, type SearchPort, type ToolContext } from "@omnesis/agent";
import { createFetchManyTool } from "@omnesis/agent/src/tools/fetch-many.js";
import {
  originalSnapshot,
  relatedOriginals,
  type RelatedOriginals,
} from "../brain/knowledge/related-originals.js";
import { setDocumentCaption } from "../data/document-captions.js";
import { createFreshTestMemoryDatabase } from "../testing/fresh-database.js";
import { recallDocuments, recallTool } from "./knowledge-recall.js";
import { createGatewayDocumentPort } from "./ports.js";

const ctx: ToolContext = { sessionId: "owner", messageId: "turn", caller: { kind: "operator" } };
const question = "What padlock opens my cobalt canoe rack?";
const request = { question, limit: 3 };
const regular = ["rack", "class", "advert"];
const full = ["rack", "yard", "key"];
function rig() {
  const db = createFreshTestMemoryDatabase();
  onTestFinished(() => {
    db.close();
  });
  const put = db.prepare(
    `INSERT INTO documents
      (id,provider_id,source_id,external_id,title,content,content_hash,metadata,
      source_created_at,source_updated_at,ingested_at,updated_at)
      VALUES(?,'synthetic','synthetic:stories',?,?,?,'v1','{}','2026-04-15','2026-04-15','2026-04-15','2026-04-15')`,
  );
  const list = [
    ["rack", "Cobalt canoe rack", "We registered your vessel with Marigold Sound."],
    ["class", "Canoe school", "The reservation office opens at eight."],
    ["advert", "Rack sale", "One day only."],
    ["yard", "Marigold Sound", "Your current berth is labelled “cloud slate”."],
    ["key", "Cloud Slate", "Use the brass padlock on the far side."],
  ] as const;
  for (const [id, title, text] of list) put.run(id, id, title, text);
  const change = () =>
    db.exec("UPDATE documents SET content='Reassigned.',content_hash='v2' WHERE id='yard'");
  const hits = list.map(([documentId, title]) => ({
    documentId,
    title,
    sourceId: "synthetic:stories",
    sourceType: "synthetic",
  }));
  const port: SearchPort = {
    search: vi.fn(async ({ query }) => ({ query, durationMs: 0, results: hits.slice(0, 3) })),
    originalSnapshot: (ids) => originalSnapshot(db, ids),
    originalPreviews: (h) => [...h],
  };
  const related: RelatedOriginals = vi.fn(async (ids, focus, signal) =>
    relatedOriginals(db, ids, focus, () => signal.throwIfAborted()),
  );
  const reads = new CitationReads();
  const fetch = createFetchManyTool({ port: createGatewayDocumentPort(db), citationReads: reads });
  const tool = recallTool(port, fetch, () => true, related, Date.now, reads);
  return { db, port, related, tool, reads, change, fetch, hits };
}

it("gets all three bodies through one literal question and ordinary citation reads", async () => {
  const { port, tool, reads, related } = rig();
  const result = await tool.invoke(request, ctx);
  expect(port.search).toHaveBeenCalledTimes(1);
  expect(port.search).toHaveBeenCalledWith(
    expect.objectContaining({ query: question, literal: true, originalsOnly: true }),
    undefined,
  );
  expect(related).toHaveBeenCalledTimes(1);
  expect(result).toMatchObject({
    kind: "document.batch",
    items: full.map((documentId) => ({ kind: "document", ref: { documentId } })),
  });
  expect(
    reads
      .snapshot(ctx)
      .map((r) => r.documentId)
      .sort(),
  ).toEqual([...full].sort());
  expect(JSON.stringify(result)).not.toMatch(/"mention"|snapshot/);
});

it("does not run new lookups for surveys, followups, small budgets or callers without revision checks", async () => {
  const { port, related, tool } = rig();
  for (const extra of [{ survey: true }, { alreadyRead: ["rack"] }, { limit: 2 }]) {
    await recallDocuments(port, { ...request, ...extra }, ctx, () => true, related);
  }
  await recallDocuments(
    { ...port, originalSnapshot: undefined },
    request,
    ctx,
    () => true,
    related,
  );
  expect(vi.mocked(related).mock.calls.map((call) => call[1]?.direct)).toEqual([
    undefined,
    undefined,
    undefined,
    undefined,
  ]);
  expect(
    await tool.invoke(request, { ...ctx, caller: { kind: "integration", slug: "test" } }),
  ).toMatchObject({ kind: "error" });
  expect(related).toHaveBeenCalledTimes(4);
});

it("never buys an incomplete path by dropping a structural, joint or subject witness", async () => {
  const { port, related, hits } = rig();
  const classRef = hits[1]!;
  for (const edge of ["succeeds", "co-support"] as const) {
    const { ids } = await recallDocuments(
      port,
      request,
      ctx,
      () => true,
      async (...args) => [
        {
          edge,
          from: "rack",
          ref: classRef,
          ...(edge === "co-support" ? { joint: [["rack", "class"]] } : {}),
        },
        ...(await related(...args)),
      ],
    );
    expect(ids).toEqual(regular);
  }
  const paired: SearchPort = {
    ...port,
    search: async (input, signal) =>
      input.query === question
        ? port.search(input, signal)
        : { query: input.query, durationMs: 0, results: [classRef] },
  };
  const { ids } = await recallDocuments(
    paired,
    { ...request, subjects: ["school"] },
    ctx,
    () => true,
    related,
  );
  expect(ids).toContain("class");
  expect(ids).not.toContain("key");
  expect(ids).not.toContain("yard");
});

it("drops a stale proposal before selection, and an unreadable worker cannot block ordinary recall", async () => {
  const { port, related, change } = rig();
  const stale = await recallDocuments(
    port,
    request,
    ctx,
    () => true,
    async (...args) => {
      const rows = await related(...args);
      change();
      return rows;
    },
  );
  expect(stale.ids).toEqual(regular);
  const unavailable = await recallDocuments(
    port,
    request,
    ctx,
    () => true,
    async () => {
      throw Error("worker unavailable");
    },
  );
  expect(unavailable.ids).toEqual(regular);
});

it("revokes staged reads if an intermediate changes in flight or before publication", async () => {
  for (const when of ["fetch", "publication"]) {
    const { port, related, reads, change, fetch } = rig();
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
    expect(publication.check?.() ?? result).toMatchObject({
      kind: "error",
      code: "recall_unavailable",
    });
    expect(reads.snapshot(ctx)).toEqual([]);
  }
});
it("keeps displaced search alternatives as unopened leads without granting reads", async () => {
  const { tool, reads } = rig();
  const result = await tool.invoke({ ...request, includeLeads: true }, ctx);
  if (result.kind !== "document.batch") throw Error("Expected a batch");
  expect(result.unopened?.map((hit) => hit.documentId).sort()).toEqual(["advert", "class"]);
  expect(
    reads
      .snapshot(ctx)
      .map((row) => row.documentId)
      .sort(),
  ).toEqual([...full].sort());
  expect(reads.requiresRead(ctx, "class")).toBe(true);
});

it.each(["edit", "first caption"])(
  "rechecks an intermediate just before the fetch snapshot (%s)",
  async (mutation) => {
    const { db, port, tool, reads, change } = rig();
    const read = port.originalSnapshot!;
    let changed = false;
    port.originalSnapshot = (ids) => {
      const snapshot = read(ids);
      if (!changed && ids.includes("yard")) {
        changed = true;
        queueMicrotask(() => {
          if (mutation === "edit") change();
          else {
            expect(
              setDocumentCaption(db, {
                documentId: "yard",
                text: "A path with a compass",
                pictureEtag: "v1",
                model: "test",
                promptVersion: 1,
                createdAt: "2026-04-12T10:00:00Z",
              }),
            ).toBe(true);
            expect(
              db.prepare("SELECT content_hash FROM documents WHERE id='yard'").pluck().get(),
            ).toBe("v1");
          }
        });
      }
      return snapshot;
    };
    expect(await tool.invoke(request, ctx)).toMatchObject({
      kind: "error",
      code: "recall_unavailable",
    });
    expect(changed).toBe(true);
    expect(reads.snapshot(ctx)).toEqual([]);
  },
);
