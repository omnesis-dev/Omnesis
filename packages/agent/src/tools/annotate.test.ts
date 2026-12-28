// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, it } from "vitest";

import { createAnnotateManyTool } from "./annotate-many.js";
import { createAnnotateTool } from "./annotate.js";
import type { DocumentPort, DocumentPortResult } from "./types.js";

function port(fixture: DocumentPortResult | null): DocumentPort {
  return { fetch: async () => fixture };
}

const REF = {
  documentId: "doc1",
  sourceType: "gmail",
  sourceId: "gmail:self",
  title: "Re: status",
} as const;

const FIXTURE = {
  ref: REF,
  document: {
    id: "doc1",
    content:
      "Hello team,\n\nThe deploy went green at 14:32 UTC and traffic is steady.\nWill follow up tomorrow.\n\nA.",
  },
} satisfies DocumentPortResult;

const CTX = { sessionId: "S", messageId: "M" } as const;

describe("createAnnotateTool", () => {
  it("records a quote-only citation", async () => {
    const tool = createAnnotateTool({ port: port(FIXTURE) });
    const r = await tool.invoke(
      { documentId: "doc1", quote: "deploy went green at 14:32 UTC" },
      CTX,
    );
    expect(r.kind).toBe("annotate.recorded");
    if (r.kind === "annotate.recorded") {
      expect(r.documentId).toBe("doc1");
      expect(r.quote).toBe("deploy went green at 14:32 UTC");
      expect(r.note).toBeUndefined();
      expect(r.ref.title).toBe("Re: status");
    }
  });

  it("records a note-only citation", async () => {
    const tool = createAnnotateTool({ port: port(FIXTURE) });
    const r = await tool.invoke({ documentId: "doc1", note: "scheduled vendor sync" }, CTX);
    expect(r.kind).toBe("annotate.recorded");
    if (r.kind === "annotate.recorded") {
      expect(r.note).toBe("scheduled vendor sync");
      expect(r.quote).toBeUndefined();
    }
  });

  it("records a citation with both quote and note", async () => {
    const tool = createAnnotateTool({ port: port(FIXTURE) });
    const r = await tool.invoke(
      { documentId: "doc1", quote: "anything goes", note: "why this matters" },
      CTX,
    );
    expect(r.kind).toBe("annotate.recorded");
    if (r.kind === "annotate.recorded") {
      expect(r.quote).toBe("anything goes");
      expect(r.note).toBe("why this matters");
    }
  });

  it("accepts a quote that doesn't appear in the body — no validation", async () => {
    const tool = createAnnotateTool({ port: port(FIXTURE) });
    const r = await tool.invoke(
      { documentId: "doc1", quote: "this text is nowhere in the body" },
      CTX,
    );
    expect(r.kind).toBe("annotate.recorded");
  });

  it("accepts a citation with neither quote nor note", async () => {
    const tool = createAnnotateTool({ port: port(FIXTURE) });
    const r = await tool.invoke({ documentId: "doc1" }, CTX);
    expect(r.kind).toBe("annotate.recorded");
    if (r.kind === "annotate.recorded") {
      expect(r.quote).toBeUndefined();
      expect(r.note).toBeUndefined();
    }
  });

  it("returns actionable feedback when the document id does not resolve", async () => {
    const tool = createAnnotateTool({ port: port(null) });
    const r = await tool.invoke({ documentId: "analytics-row-17", note: "n/a" }, CTX);
    expect(r.kind).toBe("error");
    if (r.kind === "error") {
      expect(r.code).toBe("document_not_found");
      expect(r.message).toContain("search_many");
      expect(r.message).toContain("raw run_sql row");
      expect(r.message).toContain("cite_record");
      expect(r.message).toContain("No citation was recorded");
    }
  });

  it("returns retryable feedback when document validation fails", async () => {
    const tool = createAnnotateTool({
      port: {
        fetch: async () => {
          throw new Error("transient db error");
        },
      },
    });
    const r = await tool.invoke({ documentId: "doc1", note: "citation note" }, CTX);
    expect(r.kind).toBe("error");
    if (r.kind === "error") {
      expect(r.code).toBe("document_lookup_failed");
      expect(r.message).toContain("Retry annotate_many");
      expect(r.message).toContain("no citation was recorded");
    }
  });

  it("rejects an empty documentId", async () => {
    const tool = createAnnotateTool({ port: port(FIXTURE) });
    const r = await tool.invoke({ documentId: "", quote: "x" }, CTX);
    expect(r.kind).toBe("error");
    if (r.kind === "error") expect(r.code).toBe("invalid_args");
  });

  it("quoteAuthor is passed through when quote is present (non-self → quoteIsSelf absent)", async () => {
    const tool = createAnnotateTool({ port: port(FIXTURE) });
    const r = await tool.invoke(
      { documentId: "doc1", quote: "some text", quoteAuthor: "Alice" },
      CTX,
    );
    expect(r.kind).toBe("annotate.recorded");
    if (r.kind === "annotate.recorded") {
      expect(r.quoteAuthor).toBe("Alice");
      expect(r.quote).toBe("some text");
      expect(r.quoteIsSelf).toBeUndefined();
    }
  });

  it('resolves quoteIsSelf=true when the author is the user ("You")', async () => {
    const tool = createAnnotateTool({ port: port(FIXTURE) });
    const r = await tool.invoke(
      { documentId: "doc1", quote: "I will follow up tomorrow", quoteAuthor: "You" },
      CTX,
    );
    expect(r.kind).toBe("annotate.recorded");
    if (r.kind === "annotate.recorded") {
      expect(r.quoteAuthor).toBe("You");
      expect(r.quoteIsSelf).toBe(true);
    }
  });

  it("quoteIsSelf is absent when there is no quote, even with a self author", async () => {
    const tool = createAnnotateTool({ port: port(FIXTURE) });
    const r = await tool.invoke({ documentId: "doc1", quoteAuthor: "You", note: "n" }, CTX);
    expect(r.kind).toBe("annotate.recorded");
    if (r.kind === "annotate.recorded") {
      expect(r.quoteAuthor).toBeUndefined();
      expect(r.quoteIsSelf).toBeUndefined();
    }
  });

  it("quoteAuthor is stripped when quote is absent", async () => {
    const tool = createAnnotateTool({ port: port(FIXTURE) });
    const r = await tool.invoke(
      { documentId: "doc1", quoteAuthor: "Alice", note: "some note" },
      CTX,
    );
    expect(r.kind).toBe("annotate.recorded");
    if (r.kind === "annotate.recorded") {
      expect(r.quoteAuthor).toBeUndefined();
      expect(r.note).toBe("some note");
    }
  });

  it("quoteAuthor is stripped when quote is absent but note is present", async () => {
    const tool = createAnnotateTool({ port: port(FIXTURE) });
    const r = await tool.invoke(
      { documentId: "doc1", quoteAuthor: "Bob", note: "important context" },
      CTX,
    );
    expect(r.kind).toBe("annotate.recorded");
    if (r.kind === "annotate.recorded") {
      expect(r.quoteAuthor).toBeUndefined();
      expect(r.quote).toBeUndefined();
      expect(r.note).toBe("important context");
    }
  });

  it("summarize produces a docId + quote excerpt", () => {
    const tool = createAnnotateTool({ port: port(FIXTURE) });
    const s = tool.summarize?.({ documentId: "doc1234567890ABC", quote: "shipped at 14:32 UTC" });
    expect(s).toContain("doc1234567890ABC");
    expect(s).toContain("shipped");
  });
});

it("records the authorized fetched canonical identity rather than its lookup alias", async () => {
  const tool = createAnnotateTool({ port: port(FIXTURE) });
  expect(await tool.invoke({ documentId: "alias:status" }, CTX)).toMatchObject({
    kind: "annotate.recorded",
    documentId: "doc1",
    ref: REF,
  });
  expect(
    await createAnnotateTool({ port: port(null) }).invoke({ documentId: "alias:private" }, CTX),
  ).toMatchObject({ kind: "error", code: "document_not_found" });
});

it("keeps the original preview out of a Brain citation even before the batch finishes", async () => {
  const snippet = "Both stalls close today. East has locker 117. West has locker 560.";
  const body = {
    ref: { ...REF, snippet, openLoops: [], annotations: [], temporalAnnotations: [] },
    document: { ...FIXTURE.document, content: snippet },
  };
  let enabled = true;
  const tool = createAnnotateTool({ port: port(body), checkOwnerQuotes: () => enabled });
  const cite = (quote?: string) =>
    tool.invoke(
      { documentId: "doc1", quote, note: "Which stall?" },
      { ...CTX, caller: { kind: "operator" } },
    );
  for (const quote of ["Both stalls close today.", undefined]) {
    const item = await cite(quote);
    expect(item).toMatchObject({ kind: "annotate.recorded", ref: REF, note: "Which stall?" });
    expect(item).not.toHaveProperty("ref.snippet");
    for (const field of ["openLoops", "annotations", "temporalAnnotations"])
      expect(item).not.toHaveProperty("ref." + field);
    expect(JSON.stringify(item)).not.toContain("locker");
  }
  expect(body.ref).toMatchObject({
    snippet,
    openLoops: [],
    annotations: [],
    temporalAnnotations: [],
  });
  enabled = false;
  expect(await cite()).toMatchObject({ ref: { snippet } });
});

it.each([true, false])(
  "keeps the stricter owner checks if Brain is enabled at either side of the fetch (%s)",
  async (start) => {
    const pending = Promise.withResolvers<DocumentPortResult>();
    const snippet = "Two locations. The west locker has pin 842.";
    let enabled = start;
    const deps = { port: { fetch: () => pending.promise }, checkOwnerQuotes: () => enabled };
    const owner = { ...CTX, caller: { kind: "operator" as const } };
    const direct = createAnnotateTool(deps).invoke(
      { documentId: "doc1", quote: "fabricated" },
      owner,
    );
    const progress: unknown[] = [];
    const batch = createAnnotateManyTool(deps).invoke(
      {
        annotations: [
          { documentId: "doc1", quote: "Two locations." },
          { documentId: "doc1", quote: "invented" },
        ],
      },
      {
        ...owner,
        onChildResult(event) {
          progress.push(event.result);
        },
      },
    );
    enabled = !enabled;
    pending.resolve({
      ...FIXTURE,
      document: { ...FIXTURE.document, content: snippet },
      ref: { ...REF, snippet },
    });
    expect(await direct).toMatchObject({ kind: "error", code: "citation_read_required" });
    const result = await batch;
    expect(result).toMatchObject({
      kind: "annotate.batch",
      items: [{ kind: "annotate.recorded" }, { kind: "error", code: "citation_read_required" }],
    });
    expect(progress).toHaveLength(2);
    expect(JSON.stringify([progress, result])).not.toContain("842");
  },
);

it("keeps queued citation previews private after an opt-out during the first group", async () => {
  let enabled = true;
  const snippet = "West entrance. Call 119 to enter.";
  const batch = createAnnotateManyTool({
    port: port({
      ...FIXTURE,
      ref: { ...REF, snippet },
      document: { ...FIXTURE.document, content: snippet },
    }),
    checkOwnerQuotes: () => enabled,
  });
  const progress: unknown[] = [];
  const result = await batch.invoke(
    {
      annotations: Array.from({ length: 10 }, () => ({
        documentId: "doc1",
        quote: "West entrance.",
      })),
    },
    {
      ...CTX,
      caller: { kind: "operator" },
      onChildResult({ result }) {
        enabled = false;
        progress.push(result);
      },
    },
  );
  expect(progress).toHaveLength(10);
  expect(JSON.stringify([progress, result])).not.toContain("119");
});

it("checks a search-only owner quotation against the current body without turning a note into a read", async () => {
  let enabled = true;
  const tool = createAnnotateTool({ port: port(FIXTURE), checkOwnerQuotes: () => enabled });
  const cite = (quote?: string) =>
    tool.invoke(
      { documentId: "doc1", quote, note: "Change" },
      { ...CTX, caller: { kind: "operator" } },
    );
  expect(await cite("The deploy went green at 14:32 UTC")).toMatchObject({
    kind: "annotate.recorded",
  });
  expect(await cite("Hello team, The deploy went green")).toMatchObject({
    kind: "annotate.recorded",
    quote: "Hello team,\n\nThe deploy went green",
  });
  expect(await cite("The deploy went green at 14:20 UTC")).toMatchObject({
    kind: "error",
    code: "citation_read_required",
  });
  expect(await cite("  ")).toMatchObject({ kind: "error" });
  expect(await cite()).toMatchObject({ kind: "annotate.recorded" });
  enabled = false;
  expect(
    await tool.invoke(
      { documentId: "doc1", quote: "A claim never read." },
      { ...CTX, caller: { kind: "operator" }, requireCitationRead: true },
    ),
  ).toMatchObject({
    kind: "error",
    code: "citation_read_required",
  });
  expect(await cite("Unchecked outside the feature gate.")).toMatchObject({
    kind: "annotate.recorded",
  });
});

it("keeps direct quote matching out of strict and unrelated turns", async () => {
  const cite = (strict: boolean) =>
    createAnnotateTool({
      port: { ...port(FIXTURE), requiresCitationRead: strict },
      checkOwnerQuotes: () => true,
    });
  expect(
    await cite(true).invoke(
      { documentId: "doc1", quote: "Hello team" },
      { ...CTX, caller: { kind: "operator" } },
    ),
  ).toMatchObject({ kind: "error", code: "citation_read_required" });
  expect(await cite(false).invoke({ documentId: "doc1", quote: "Other use" }, CTX)).toMatchObject({
    kind: "annotate.recorded",
  });
});

it("keeps search-only quotations unambiguous and bounded after matching whitespace", async () => {
  const cite = (content: string, quote = "Stage lamps") =>
    createAnnotateTool({
      port: port({ ref: REF, document: { id: "doc1", content } }),
      checkOwnerQuotes: () => true,
    }).invoke({ documentId: "doc1", quote }, { ...CTX, caller: { kind: "operator" } });
  for (const content of [
    "Stage\nlamps. Stage  lamps.",
    "Stage" + " ".repeat(1024) + "lamps",
    "🦢".repeat(33_000) + "Stage\nlamps",
  ]) {
    expect(await cite(content)).toMatchObject({ kind: "error", code: "citation_read_required" });
  }
  const large = "🦢".repeat(33_000) + "Stage lamps";
  expect(await cite(large)).toMatchObject({ kind: "annotate.recorded", quote: "Stage lamps" });
});
