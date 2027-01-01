// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, it } from "vitest";

import { toolResultSchema, type ToolResult } from "@omnesis/core";

import { fitToolResultForModel } from "./tool-result-budget.js";
import { serializeToolResultForModel } from "./tool-result-text.js";

function searchResults(query: string, hits: number, snippetChars: number): ToolResult {
  return {
    kind: "search.results",
    query,
    durationMs: 12,
    results: Array.from({ length: hits }, (_, i) => ({
      documentId: `doc_${query.replace(/\W/g, "_")}_${i}`,
      sourceType: "notes",
      sourceId: "notes_synthetic",
      title: `Synthetic note ${i} for ${query}`,
      snippet: "Q4 budget review line item. "
        .repeat(Math.ceil(snippetChars / 28))
        .slice(0, snippetChars),
    })),
  };
}

function searchBatch(queries: number, hits: number, snippetChars: number): ToolResult {
  return {
    kind: "search.batch",
    items: Array.from({ length: queries }, (_, i) =>
      searchResults(`synthetic query ${i}`, hits, snippetChars),
    ),
  } as ToolResult;
}

function document(documentId: string) {
  return {
    kind: "document" as const,
    ref: { documentId, sourceType: "fixture", sourceId: "fixture" },
    document: { id: documentId, content: "Opening line." + "a".repeat(1000) },
  };
}

describe("fitToolResultForModel", () => {
  it("hands a result that fits to the model unchanged", () => {
    const result = searchBatch(3, 4, 200);
    const fitted = fitToolResultForModel(result, 45_000);
    expect(fitted.result).toBe(result);
    expect(fitted.text).toBe(serializeToolResultForModel(result));
    expect(fitted.shrink).toBeUndefined();
  });

  it("drops optional unopened hits before omitting any delivered document", () => {
    const direct: ToolResult = {
      kind: "document.batch",
      items: ["a", "b"].map((id) => ({
        kind: "document",
        ref: { documentId: id, sourceType: "sample", sourceId: "sample" },
        document: { id, content: "Text ".repeat(170) },
      })),
    };
    const withHits: ToolResult = {
      ...direct,
      unopened: [{ documentId: "c", sourceType: "sample", sourceId: "sample", snippet: "Other." }],
    };
    const options = { toolName: "knowledge_recall" };
    const full = serializeToolResultForModel(direct);
    const kept = fitToolResultForModel(withHits, full.length, options);
    expect(kept.text).toBe(full);
    expect(kept.result).toEqual(direct);
    expect(kept.shrink).toMatchObject({ omittedItems: 0, cut: false });
    expect(withHits.unopened).toHaveLength(1);
    const shorter = fitToolResultForModel(withHits, full.length - 1, options);
    // Keeping the retry identifier freed room for a lead. No body is
    // dropped in order to make a preview fit.
    expect(shorter.result).toMatchObject({ unopened: withHits.unopened });
    expect(shorter.shrink).toMatchObject({ omittedItems: 1, cut: false });
    expect(shorter.text).toContain("fetch_many");
    expect(shorter.result).toMatchObject({ items: [direct.items[0], { retryDocumentId: "b" }] });
  });

  it("keeps only whole leads that fit after serializing the direct reads in the caller's zone", () => {
    const options = { toolName: "knowledge_recall", timeZone: "Pacific/Auckland" };
    const hit = (documentId: string, snippet: string) => ({
      documentId,
      sourceType: "fixture",
      sourceId: "fixture",
      snippet,
    });
    const one = hit("one", "2025-05-18T08:24:01Z");
    const skip = hit("skip", "Long ".repeat(30));
    const last = hit("two", "Ready");
    const direct = { kind: "document.batch" as const, items: [document("read")] };
    const batch = { ...direct, unopened: [one, skip, last] };
    const expected = { ...direct, unopened: [one, last] };
    const limit = serializeToolResultForModel(expected, options).length;
    const fitted = fitToolResultForModel(batch, limit, options);
    expect(fitted.result).toEqual(expected);
    expect(fitted.text).toEqual(serializeToolResultForModel(expected, options));
    expect(fitted.shrink).toMatchObject({
      deliveredCharacters: limit,
      omittedItems: 0,
      cut: false,
    });
    expect(fitToolResultForModel(batch, limit - 1, options).result).toEqual({
      ...direct,
      unopened: [one],
    });
    expect(fitToolResultForModel(batch, 36, options).shrink?.cut).toBe(true);
    expect(batch.unopened).toHaveLength(3);
  });

  it("keeps a recovery id in every omitted recall slot, including a prior failed read", () => {
    const failed = {
      kind: "error" as const,
      code: "fetch_failed",
      retryDocumentId: "retry",
      message: "Unavailable".repeat(45),
    };
    const batch: ToolResult = {
      kind: "document.batch",
      items: [document("first"), document("second"), failed],
    };
    const fitted = fitToolResultForModel(batch, 1600, { toolName: "knowledge_recall" });
    expect(fitted.shrink).toMatchObject({ omittedItems: 2, cut: false });
    expect(fitted.result).toMatchObject({
      items: [
        batch.items[0],
        { kind: "error", code: "result_too_large", retryDocumentId: "second" },
        { kind: "error", code: "result_too_large", retryDocumentId: "retry" },
      ],
    });
    expect(toolResultSchema.parse(fitted.result)).toEqual(fitted.result);
    expect(JSON.parse(fitted.text)).toEqual(fitted.result);
    expect(fitted.text.length).toBeLessThanOrEqual(1600);
    expect(fitted.text).toContain("fetch_many");
    expect(batch.items[1]!.kind).toBe("document");
    expect(batch.items[2]).toEqual(failed);
    const positional = fitToolResultForModel(batch, 1900, { toolName: "fetch_many" });
    expect(positional.text).not.toContain("retryDocumentId");
    expect(positional.text).toContain("documents from position");
  });

  it("does not spend a whole read on a long id or change an id during local time formatting", () => {
    const id = "2027-05-01T00:00:00Z";
    const large = "x".repeat(1100);
    const batch: ToolResult = {
      kind: "document.batch",
      items: [document("first"), document(large), document(id), document("tiny")],
    };
    const fitted = fitToolResultForModel(batch, 1700, {
      toolName: "knowledge_recall",
      timeZone: "America/New_York",
    });
    expect(fitted.shrink).toMatchObject({ omittedItems: 3, cut: false });
    expect(fitted.result).toMatchObject({
      items: [batch.items[0], { kind: "error" }, { kind: "error" }, { retryDocumentId: "tiny" }],
    });
    expect(fitted.text).not.toContain(large);
    expect(fitted.text).not.toContain(id);
    expect(fitted.text).toContain("alreadyRead");
    expect(fitted.text.length).toBeLessThanOrEqual(1700);
  });

  it("can recover a single over-budget original by id without giving a partial read", () => {
    const batch: ToolResult = { kind: "document.batch", items: [document("echo")] };
    const fitted = fitToolResultForModel(batch, 500, { toolName: "knowledge_recall" });
    expect(fitted.shrink).toMatchObject({ omittedItems: 1, cut: false });
    expect(fitted.result).toMatchObject({
      items: [{ code: "result_too_large", retryDocumentId: "echo" }],
    });
    expect(fitted.text).not.toContain("Opening line");
    expect(fitted.text.length).toBeLessThanOrEqual(500);
    const raw = fitToolResultForModel(batch, 40, { toolName: "knowledge_recall" });
    expect(raw.shrink?.cut).toBe(true);
    expect(raw.text.length).toBeLessThanOrEqual(40);
    expect(raw.text).not.toContain("retryDocumentId");
  });

  it("drops whole trailing batch items, each replaced by an error in its slot", () => {
    const result = searchBatch(16, 8, 480);
    const full = serializeToolResultForModel(result);
    expect(full.length).toBeGreaterThan(60_000);

    const fitted = fitToolResultForModel(result, 45_000);
    expect(fitted.text.length).toBeLessThanOrEqual(45_000);
    expect(JSON.parse(fitted.text)).toEqual(JSON.parse(serializeToolResultForModel(fitted.result)));
    expect(toolResultSchema.safeParse(fitted.result).success).toBe(true);

    const original = (result as Extract<ToolResult, { kind: "search.batch" }>).items;
    const items = (fitted.result as Extract<ToolResult, { kind: "search.batch" }>).items;
    expect(items).toHaveLength(16);
    const kept = items.findIndex((item) => item.kind === "error");
    expect(kept).toBeGreaterThan(0);
    expect(items.slice(0, kept)).toEqual(original.slice(0, kept));
    for (const item of items.slice(kept)) {
      expect(item).toMatchObject({ kind: "error", code: "result_too_large" });
      expect((item as { message: string }).message).toContain(
        `Call search_many again with only the queries from position ${kept + 1} on`,
      );
    }
    expect(fitted.shrink).toEqual({
      originalCharacters: full.length,
      deliveredCharacters: fitted.text.length,
      omittedItems: 16 - kept,
      cut: false,
    });
  });

  it("keeps as many leading items as fit, not fewer", () => {
    const result = searchBatch(16, 8, 480);
    const fitted = fitToolResultForModel(result, 45_000);
    const items = (fitted.result as Extract<ToolResult, { kind: "search.batch" }>).items;
    const kept = items.findIndex((item) => item.kind === "error");
    const original = (result as Extract<ToolResult, { kind: "search.batch" }>).items;
    const withOneMore = {
      ...result,
      items: [...original.slice(0, kept + 1), ...items.slice(kept + 1)],
    } as ToolResult;
    expect(serializeToolResultForModel(withOneMore).length).toBeGreaterThan(45_000);
  });

  it("names the tool and entries of each batch kind", () => {
    const body = "Synthetic heart-rate trend summary. ".repeat(400);
    const documents = {
      kind: "document.batch",
      items: Array.from({ length: 4 }, (_, i) => ({
        kind: "document",
        ref: { documentId: `doc_${i}`, sourceType: "notes", sourceId: "notes_synthetic" },
        document: { id: `doc_${i}`, content: body },
      })),
    } as ToolResult;
    const fitted = fitToolResultForModel(documents, 30_000);
    expect(fitted.text.length).toBeLessThanOrEqual(30_000);
    expect(fitted.text).toContain("Call fetch_many again with only the documents from position");
    expect(fitted.shrink?.cut).toBe(false);
  });

  it("cuts the text of a result that is not a batch, ending in a truncation note", () => {
    const result: ToolResult = searchResults("synthetic marathon entry form", 200, 400);
    const full = serializeToolResultForModel(result);
    const fitted = fitToolResultForModel(result, 45_000);

    expect(fitted.text.length).toBeLessThanOrEqual(45_000);
    expect(fitted.result).toBe(result);
    expect(full.startsWith(fitted.text.slice(0, fitted.text.indexOf("\n…\n")))).toBe(true);
    const note = JSON.parse(fitted.text.slice(fitted.text.indexOf("\n…\n") + 3)) as {
      truncated: { returnedCharacters: number; totalCharacters: number; note: string };
    };
    expect(note.truncated.totalCharacters).toBe(full.length);
    expect(note.truncated.returnedCharacters).toBe(fitted.text.indexOf("\n…\n"));
    expect(note.truncated.note).toContain("Narrow the call");
    expect(fitted.shrink).toMatchObject({ omittedItems: 0, cut: true });
  });

  it("cuts a batch whose first item alone is over the budget", () => {
    const result = {
      kind: "search.batch",
      items: [searchResults("q", 200, 400), searchResults("r", 2, 10)],
    } as ToolResult;
    const fitted = fitToolResultForModel(result, 45_000);
    expect(fitted.text.length).toBeLessThanOrEqual(45_000);
    expect(fitted.shrink).toMatchObject({ cut: true });
    expect(fitted.text).toContain("Call search_many with fewer queries per call");
  });

  it("never ends a cut inside a surrogate pair", () => {
    const result: ToolResult = { kind: "error", code: "synthetic", message: "😀".repeat(30_000) };
    for (const budget of [10_000, 10_001]) {
      const fitted = fitToolResultForModel(result, budget);
      const head = fitted.text.slice(0, fitted.text.indexOf("\n…\n"));
      expect(head).not.toMatch(/[\ud800-\udbff]$/u);
      expect(fitted.text.length).toBeLessThanOrEqual(budget);
    }
  });

  it("measures the text with the caller's local times annotated", () => {
    const result = searchBatch(16, 8, 480);
    const stamped = {
      ...result,
      items: (result as Extract<ToolResult, { kind: "search.batch" }>).items.map((item) =>
        item.kind === "search.results"
          ? { ...item, results: item.results.map((hit) => ({ ...hit, ts: 1_792_344_480_000 })) }
          : item,
      ),
    } as ToolResult;
    const fitted = fitToolResultForModel(stamped, 45_000, { timeZone: "America/New_York" });
    expect(fitted.text.length).toBeLessThanOrEqual(45_000);
    expect(fitted.text).toBe(
      serializeToolResultForModel(fitted.result, { timeZone: "America/New_York" }),
    );
  });
});
