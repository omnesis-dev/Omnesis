// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, it, vi } from "vitest";

import { zodToJsonSchema } from "../zod-to-json-schema.js";
import { CitationReads } from "./citation-reads.js";
import { createFetchDocumentTool } from "./fetch-document.js";
import { createFetchManyTool } from "./fetch-many.js";
import type { DocRef } from "@omnesis/core";

import type { DocumentPort, DocumentPortResult } from "./types.js";

const ctx = { sessionId: "S", messageId: "M" };

function port(
  impl: (id: string, opts?: { includeNeighbors?: boolean }) => Promise<DocumentPortResult | null>,
): DocumentPort {
  return { fetch: (id, opts) => impl(id, opts) };
}

describe("opaque fetch pointers", () => {
  it.each([createFetchDocumentTool, createFetchManyTool])(
    "explains corpus IDs separately from aliases only on supporting ports",
    (create) => {
      const ordinary = create({ port: port(async () => null) });
      expect(ordinary.description).not.toContain("wiki:<pageId>");
      const supported = create({
        port: { ...port(async () => null), supportsKnowledgeAliases: true },
      });
      expect(supported.description).toContain("alias only from an actual wiki link");
      expect(supported.description).toContain("returned documentIds are opaque corpus IDs");
      expect(supported.description).toContain("without adding wiki: or any other prefix");
      const schema = JSON.stringify(zodToJsonSchema(supported.schema));
      expect(schema).toContain("Copy it exactly; do not add a prefix");
    },
  );

  it("forwards returned corpus pointers exactly and does not guess a repair for prefixed IDs", async () => {
    const seen: string[] = [];
    const documentPort = {
      supportsKnowledgeAliases: true,
      fetch: async (id: string) => {
        seen.push(id);
        return id === "projection-detail"
          ? {
              ref: { documentId: id, sourceType: "knowledge", sourceId: "knowledge:fixture" },
              document: { id },
            }
          : null;
      },
    };
    const single = createFetchDocumentTool({ port: documentPort });
    expect((await single.invoke({ documentId: "projection-detail" }, ctx)).kind).toBe("document");
    const batch = createFetchManyTool({ port: documentPort });
    const result = await batch.invoke(
      {
        documents: [{ documentId: "projection-detail" }, { documentId: "wiki:projection-detail" }],
      },
      ctx,
    );
    expect(result.kind).toBe("document.batch");
    if (result.kind === "document.batch") {
      expect(result.items.map((item) => item.kind)).toEqual(["document", "error"]);
    }
    expect(seen).toEqual(["projection-detail", "projection-detail", "wiki:projection-detail"]);
  });
});

describe("fetch_document tool", () => {
  it("returns a document tool-result and forwards includeNeighbors", async () => {
    let seenId: string | undefined;
    let seenOpts: { includeNeighbors?: boolean } | undefined;
    const ref: DocRef = { documentId: "d1", sourceType: "gmail", sourceId: "gmail:me" };
    const neighbor: DocRef = { documentId: "d2", sourceType: "gmail", sourceId: "gmail:me" };
    const tool = createFetchDocumentTool({
      port: port(async (id, opts) => {
        seenId = id;
        seenOpts = opts;
        return { ref, document: { id, body: "the body" }, neighbors: [neighbor] };
      }),
    });
    const r = await tool.invoke({ documentId: "d1", includeNeighbors: true }, ctx);
    expect(seenId).toBe("d1");
    expect(seenOpts?.includeNeighbors).toBe(true);
    expect(r.kind).toBe("document");
    if (r.kind !== "document") return;
    expect(r.ref).toEqual(ref);
    expect(r.neighbors).toEqual([neighbor]);
  });

  it("returns a not_found error when the port returns null", async () => {
    const tool = createFetchDocumentTool({ port: port(async () => null) });
    const r = await tool.invoke({ documentId: "missing" }, ctx);
    expect(r.kind).toBe("error");
    if (r.kind === "error") expect(r.code).toBe("not_found");
  });

  it("returns a fetch_failed error when the port throws", async () => {
    const tool = createFetchDocumentTool({
      port: { fetch: async () => Promise.reject(new Error("db locked")) },
    });
    const r = await tool.invoke({ documentId: "d1" }, ctx);
    expect(r.kind).toBe("error");
    if (r.kind === "error") {
      expect(r.code).toBe("fetch_failed");
      expect(r.message).toContain("db locked");
    }
  });

  it("rejects an empty documentId", async () => {
    const tool = createFetchDocumentTool({ port: port(async () => null) });
    const r = await tool.invoke({ documentId: "" }, ctx);
    expect(r.kind).toBe("error");
    if (r.kind === "error") expect(r.code).toBe("invalid_args");
  });
});

describe("bounded default reads", () => {
  const body = "Quarterly planning notes. ".repeat(40); // 1,040 characters
  const ref: DocRef = { documentId: "long", sourceType: "notes", sourceId: "notes:fixture" };
  const longPort = port(async (id) => ({ ref, document: { id, content: body } }));

  it("distinguishes the last page from the whole original and stops at the end", async () => {
    const bounded = createFetchManyTool({ port: longPort, defaultMaxContentChars: 400 });
    expect(bounded.description).toMatch(/stop.*endOfDocument/i);
    const result = await bounded.invoke(
      {
        documents: [body.length, 800, body.length + 100, 0].map((contentOffset) => ({
          documentId: "long",
          contentOffset,
        })),
      },
      ctx,
    );
    if (result.kind !== "document.batch") throw new Error("expected batch");
    for (const index of [0, 2]) {
      expect(result.items[index]).toMatchObject({
        kind: "document",
        document: {
          content: "",
          contentRange: {
            returnedCharacters: 0,
            truncated: true,
            endOfDocument: true,
            note: expect.stringContaining("Stop"),
          },
        },
      });
      expect(result.items[index]).not.toHaveProperty("document.contentRange.nextOffset");
    }
    expect(result.items[1]).toMatchObject({
      document: {
        content: body.slice(800),
        contentRange: {
          returnedCharacters: 240,
          truncated: true,
          endOfDocument: true,
        },
      },
    });
    expect(result.items[1]).not.toHaveProperty("document.contentRange.nextOffset");
    expect(result.items[3]).toMatchObject({ document: { contentRange: { nextOffset: 400 } } });
    expect(result.items[3]).not.toHaveProperty("document.contentRange.endOfDocument");
    const ordinary = await createFetchDocumentTool({ port: longPort }).invoke(
      { documentId: "long", contentOffset: 800 },
      ctx,
    );
    expect(ordinary).not.toHaveProperty("document.contentRange.endOfDocument");
  });

  it("drops optional guidance before losing an empty terminal marker and records no citation", async () => {
    const citationReads = new CitationReads();
    const record = vi.spyOn(citationReads, "record");
    const tool = createFetchManyTool({
      port: longPort,
      defaultMaxContentChars: 400,
      citationReads,
    });
    const read = (maxCharacters: number) =>
      tool.invoke(
        { documents: [{ documentId: "long", contentOffset: body.length }] },
        { ...ctx, structuredReadDelivery: { maxCharacters, stage: () => {} } },
      );
    const full = await read(12_000);
    expect(full).toHaveProperty("items.0.document.contentRange.note");
    const budget = JSON.stringify(full, (key, value) =>
      key === "note" ? undefined : value,
    ).length;
    const compact = await read(budget);
    expect(compact).toHaveProperty("items.0.document.contentRange.endOfDocument", true);
    expect(JSON.stringify(compact).length).toBeLessThanOrEqual(budget);
    expect(record).not.toHaveBeenCalled();
    await tool.invoke({ documents: [{ documentId: "long" }] }, ctx);
    expect(record).toHaveBeenCalledTimes(1);
  });

  it("fits the terminal marker before a bounded page can earn credit", async () => {
    const content = "A" + '🪐\n"\\'.repeat(920);
    const fetch = createFetchManyTool({
      port: port(async (id) => ({ ref, document: { id, content } })),
      defaultMaxContentChars: 16384,
    });
    const read = (contentOffset: number, maxCharacters: number) =>
      fetch.invoke(
        { documents: [{ documentId: "long", contentOffset }] },
        { ...ctx, structuredReadDelivery: { maxCharacters, stage: () => {} } },
      );
    const all = await read(1, 12000);
    expect(all).toMatchObject({ items: [{ document: { contentRange: { endOfDocument: true } } }] });
    const budget = JSON.stringify(all).length - 1;
    const page = await read(1, budget);
    expect(JSON.stringify(page).length).toBeLessThanOrEqual(budget);
    expect(page).toMatchObject({
      items: [{ document: { contentRange: { nextOffset: expect.any(Number) } } }],
    });
    expect(page).not.toHaveProperty("items.0.document.contentRange.endOfDocument");
  });

  it("returns the whole body when no default cap is configured", async () => {
    const r = await createFetchDocumentTool({ port: longPort }).invoke({ documentId: "long" }, ctx);
    if (r.kind !== "document") throw new Error("expected document");
    expect((r.document as { content: string }).content).toBe(body);
    expect(r.document).not.toHaveProperty("contentRange");
  });

  it("caps an unranged read and says where the next page starts", async () => {
    const tool = createFetchDocumentTool({ port: longPort, defaultMaxContentChars: 400 });
    expect(tool.description).toContain("contentOffset set to nextOffset");
    const first = await tool.invoke({ documentId: "long" }, ctx);
    if (first.kind !== "document") throw new Error("expected document");
    expect(first.document).toMatchObject({
      content: body.slice(0, 400),
      contentRange: {
        offset: 0,
        returnedCharacters: 400,
        totalCharacters: 1040,
        truncated: true,
        nextOffset: 400,
      },
    });
    // Paging with the offset alone keeps the same bounded page size, and the
    // last page carries no further offset.
    const last = await tool.invoke({ documentId: "long", contentOffset: 800 }, ctx);
    if (last.kind !== "document") throw new Error("expected document");
    expect(last.document).toMatchObject({
      content: body.slice(800),
      contentRange: { offset: 800, returnedCharacters: 240, truncated: true },
    });
    expect(
      (last.document as unknown as { contentRange: Record<string, unknown> }).contentRange,
    ).not.toHaveProperty("nextOffset");
  });

  it("ends a page before an instant it would cut, and starts the next page on it", async () => {
    const lead = `${"Fitting at the studio. ".repeat(16)}Bring the forms. `; // 385 characters
    const timed = `${lead}**When:** 2026-10-18T17:28:00Z, doors open.`;
    const timedPort = port(async (id) => ({ ref, document: { id, content: timed } }));
    const tool = createFetchDocumentTool({ port: timedPort, defaultMaxContentChars: 400 });
    const first = await tool.invoke({ documentId: "long" }, ctx);
    if (first.kind !== "document") throw new Error("expected document");
    const instantAt = timed.indexOf("2026-10-18T17:28:00Z");
    expect(first.document).toMatchObject({
      content: timed.slice(0, instantAt),
      contentRange: { returnedCharacters: instantAt, nextOffset: instantAt },
    });
    const next = await tool.invoke({ documentId: "long", contentOffset: instantAt }, ctx);
    if (next.kind !== "document") throw new Error("expected document");
    expect((next.document as { content: string }).content).toMatch(/^2026-10-18T17:28:00Z, doors/u);
  });

  it("lets an explicit range override the default and leaves short bodies whole", async () => {
    const tool = createFetchDocumentTool({ port: longPort, defaultMaxContentChars: 400 });
    const wide = await tool.invoke({ documentId: "long", maxContentChars: 2000 }, ctx);
    if (wide.kind !== "document") throw new Error("expected document");
    expect((wide.document as { content: string }).content).toBe(body);
    const short = createFetchDocumentTool({
      port: port(async (id) => ({ ref, document: { id, content: "Short memo." } })),
      defaultMaxContentChars: 400,
    });
    const whole = await short.invoke({ documentId: "short" }, ctx);
    if (whole.kind !== "document") throw new Error("expected document");
    expect(whole.document).toEqual({ id: "short", content: "Short memo." });
  });

  it("returns a small error instead of a zero-length continuation when document details alone do not fit", async () => {
    const tool = createFetchManyTool({
      port: port(async (id) => ({
        ref,
        document: { id, content: body, title: "X".repeat(25_000) },
      })),
      defaultMaxContentChars: 16_384,
    });
    const result = await tool.invoke(
      { documents: [{ documentId: "long" }] },
      { ...ctx, structuredReadDelivery: { maxCharacters: 12_000, stage: () => {} } },
    );
    expect(result).toMatchObject({ items: [{ kind: "error", code: "result_too_large" }] });
    expect(JSON.stringify(result).length).toBeLessThan(12_000);
  });

  it("keeps surrogate pairs together in later batch positions and rejects a split starting offset", async () => {
    const content = "A🪐B";
    const fetch = createFetchManyTool({
      port: port(async (id) => ({ ref, document: { id, content } })),
      defaultMaxContentChars: 16_384,
    });
    const get = async (contentOffset: number, maxContentChars: number) => {
      const result = await fetch.invoke(
        {
          documents: [
            { documentId: "long" },
            { documentId: "long", contentOffset, maxContentChars },
          ],
        },
        { ...ctx, structuredReadDelivery: { maxCharacters: 12_000, stage: () => {} } },
      );
      if (result.kind !== "document.batch") throw Error("Expected documents");
      return result.items[1]!;
    };
    const first = await get(0, 2);
    expect(first).toMatchObject({ document: { content: "A", contentRange: { nextOffset: 1 } } });
    const last = await get(1, 3);
    expect(last).toMatchObject({ document: { content: "🪐B", contentRange: { offset: 1 } } });
    expect(await get(2, 2)).toMatchObject({ kind: "error", code: "invalid_args" });
    expect(await get(1, 1)).toMatchObject({ kind: "error", code: "invalid_args" });
  });

  it("applies the cap to every document of a fetch_many batch", async () => {
    const tool = createFetchManyTool({ port: longPort, defaultMaxContentChars: 400 });
    expect(tool.description).toContain("contentOffset set to nextOffset");
    const r = await tool.invoke(
      { documents: [{ documentId: "long" }, { documentId: "long", contentOffset: 400 }] },
      ctx,
    );
    if (r.kind !== "document.batch") throw new Error("expected batch");
    expect(
      r.items.map((item) =>
        item.kind === "document" ? (item.document as { content: string }).content.length : -1,
      ),
    ).toEqual([400, 400]);
  });
});
