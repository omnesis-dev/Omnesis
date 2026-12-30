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

const bothLanterns = "What is the collection date for my compass lanterns?";
const oneLantern = "What is the collection date for my woven compass lanterns?";
function distinctRig() {
  const env = rig();
  const { db, port } = env;
  port.indexedReferencePairs = vi.fn((first, second) =>
    [first, second].every(
      ([key, from, to]) =>
        (key === "wr5930" && from === "rack" && to === "key") ||
        (key === "wr4579" && from === "class" && to === "yard"),
    ),
  );
  const put = db.prepare("UPDATE documents SET title=?,content=? WHERE id=?");
  const records = [
    ["rack", "Woven compass lanterns", "The woven lantern for my stall was reserved as WR-5930."],
    ["class", "Paper compass lanterns", "The paper lantern for the hall is WR-4579."],
    ["advert", "Assembly", "Collection date reminders for lanterns."],
    ["yard", "", "Collection on Tuesday for WR4579."],
    ["key", "", "Collection on Friday for WR5930."],
  ] as const;
  const hits = records.map(([documentId, title, body]) => {
    put.run(title, body, documentId);
    return { documentId, title, sourceId: "synthetic:stories", sourceType: "synthetic" };
  });
  vi.mocked(port.search).mockImplementation(async ({ query }) => ({
    query,
    durationMs: 0,
    results: hits,
  }));
  return { ...env, hits };
}
it("makes room for both complete readings or keeps the ordinary reads if they do not fit", async () => {
  const { port, related } = distinctRig();
  const read = (limit: number) =>
    recallDocuments(port, { question: bothLanterns, limit }, ctx, () => true, related);
  expect((await read(3)).ids).toEqual(regular);
  expect((await read(4)).ids.sort()).toEqual(["class", "key", "rack", "yard"]);
});
it("leaves the unrelated answer closed without granting it citation authority", async () => {
  const { tool, reads } = distinctRig();
  const result = await tool.invoke({ question: oneLantern, limit: 5, includeLeads: true }, ctx);
  if (result.kind !== "document.batch") throw Error("Expected original records");
  expect(result.unopened?.map((hit) => hit.documentId)).toEqual(["yard"]);
  const delivered = reads.snapshot(ctx).map((r) => r.documentId);
  expect(delivered).toContain("key");
  expect(delivered).not.toContain("yard");
  expect(reads.requiresRead(ctx, "yard")).toBe(true);
});
it.each(["fetch", "publication"])(
  "withdraws a narrow choice when the unopened comparison changes during %s",
  async (when) => {
    const { port, related, change, reads, fetch } = distinctRig();
    let opened: unknown;
    const publication: NonNullable<ToolContext["citationPublication"]> = {};
    const tool = recallTool(
      port,
      {
        ...fetch,
        async invoke(args, turn) {
          const result = await fetch.invoke(args, turn);
          opened = result;
          if (when === "fetch") change();
          return result;
        },
      },
      () => true,
      related,
      Date.now,
      reads,
    );
    const result = await tool.invoke(
      { question: oneLantern, limit: 5 },
      { ...ctx, citationPublication: publication },
    );
    expect(opened).toMatchObject({
      kind: "document.batch",
      items: Array(4).fill({ kind: "document" }),
    });
    expect(JSON.stringify(opened)).not.toContain("WR4579");
    if (when === "publication") {
      expect(result.kind).toBe("document.batch");
      change();
    }
    expect(publication.check?.() ?? result).toMatchObject({
      kind: "error",
      code: "recall_unavailable",
    });
    expect(reads.snapshot(ctx)).toEqual([]);
  },
);

it("allows ordinary reads only when the index is unavailable or a number is reused", async () => {
  const { port, related } = distinctRig();
  for (const veto of [undefined, vi.fn(() => false)]) {
    const p = { ...port, indexedReferencePairs: veto };
    const { ids } = await recallDocuments(
      p,
      { question: bothLanterns, limit: 4 },
      ctx,
      () => true,
      related,
    );
    expect(ids).toEqual(["rack", "class", "advert", "yard"]);
    if (veto) expect(veto).toHaveBeenCalledTimes(1);
  }
  expect(vi.mocked(related).mock.calls[0]![1]?.direct?.compare).toBeUndefined();
});

it("avoids the comparison for a multi-subject request or a three-read budget", async () => {
  const { port, related } = distinctRig();
  for (const extra of [{ limit: 4, subjects: ["another subject"] }, { limit: 3 }]) {
    await recallDocuments(port, { question: bothLanterns, ...extra }, ctx, () => true, related);
  }
  expect(port.indexedReferencePairs).not.toHaveBeenCalled();
  expect(vi.mocked(related).mock.calls.every(([, f]) => !f?.direct?.compare)).toBe(true);
});

it.each(["source", "target", "joint"] as const)(
  "keeps a structural or joint %s even when a competing detail would otherwise be dropped",
  async (position) => {
    const { port, related, hits } = distinctRig();
    const read: RelatedOriginals = async (...args) => [
      ...(await related(...args)),
      {
        edge: position === "joint" ? "co-support" : "replies-to",
        from: position === "source" ? "advert" : "rack",
        ref: hits[position === "source" ? 0 : 2]!,
        ...(position === "joint" ? { joint: [["rack", "advert"]] } : {}),
      },
    ];
    const { ids } = await recallDocuments(
      port,
      { question: bothLanterns, limit: 4 },
      ctx,
      () => true,
      read,
    );
    expect(ids).toContain("advert");
    expect(ids).toContain("rack");
    expect(port.indexedReferencePairs).toHaveBeenCalled();
  },
);

it.each(["third", "window", "caption"])(
  "rejects changes to a %s hit with no previews at publication",
  async (where) => {
    const { port, tool, reads, db } = distinctRig();
    const publication: NonNullable<ToolContext["citationPublication"]> = {};
    const result = await tool.invoke(
      { question: bothLanterns, limit: 4 },
      { ...ctx, citationPublication: publication },
    );
    if (result.kind !== "document.batch") throw Error("Missing returned originals");
    expect(
      result.items
        .map((item) => (item.kind === "document" ? item.ref.documentId : item.code))
        .sort(),
    ).toEqual(["class", "key", "rack", "yard"]);
    if (where === "third") port.indexedReferencePairs = () => false;
    if (where === "window")
      db.exec(
        "UPDATE documents SET content_hash='v3',content='An unrelated assignment' WHERE id='advert'",
      );
    if (where === "caption")
      expect(
        setDocumentCaption(db, {
          documentId: "advert",
          text: "A collection",
          pictureEtag: "x",
          model: "test",
          promptVersion: 1,
          createdAt: "2026-04-12T10:00:00Z",
        }),
      ).toBe(true);
    expect(publication.check?.()).toMatchObject({ kind: "error", code: "recall_unavailable" });
    expect(reads.snapshot(ctx)).toEqual([]);
  },
);
