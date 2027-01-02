// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { expect, it } from "vitest";
import { CAPTION_LABEL } from "@omnesis/core";
import { buildBuiltinTools } from "./registry.js";
import { CitationReads } from "./citation-reads.js";
import { createFetchManyTool } from "./fetch-many.js";
import { createAnnotateManyTool, ownerRecallCitations } from "./annotate-many.js";
import type { ToolContext } from "../backend.js";
import type { DocumentPort } from "./types.js";

const ctx = { sessionId: "session", messageId: "turn" };
function fixture(
  limit = 512,
  content = "Prism assembly is complete. Calibration is planned.",
  requiresCitationRead = true,
  caption?: { text: string; model: string; createdAt: string },
) {
  let version = "one";
  let visible = true;
  const port: DocumentPort = {
    requiresCitationRead,
    async fetch(id) {
      if (!visible) return null;
      const documentId = id === "wiki:prism" ? "page" : id;
      return {
        ref: { documentId, sourceId: "fixture", sourceType: "fixture" },
        document: {
          id: documentId,
          content,
          ...(caption ? { caption } : {}),
          references: ["original"],
        },
        readSnapshot: { documentId, version },
      };
    },
  };
  const citationReads = new CitationReads(limit);
  return {
    port,
    citationReads,
    fetch: createFetchManyTool({ port, citationReads }),
    cite: createAnnotateManyTool({ port, citationReads }),
    change: (body?: string) => {
      version = "two";
      if (body !== undefined) content = body;
    },
    hide: () => {
      visible = false;
    },
  };
}
it("describes current opened originals only to the owner while preserving the batch validator", () => {
  const ordinary = fixture().cite;
  const owner = ownerRecallCitations();
  expect(ordinary.description).not.toContain("OPEN");
  expect(ordinary.description).toContain("explicitly fetched");
  expect(owner.description).toContain("OPEN");
  expect(owner.description).toContain("Open originals");
  expect(owner.description).toContain("unopened");
  expect(owner.description).toContain("supplied by the gateway this turn");
  expect(owner.description).toContain("without certifying a read");
  expect(owner.description).not.toContain("explicitly fetched");
  const id = owner.schema.shape.annotations.element.shape.documentId.description;
  expect(id).toContain("knowledge_recall");
  expect(id).toContain("cite_record");
  const item = { documentId: "fixture", quote: "Prism assembly" };
  for (const annotations of [
    [],
    [item],
    Array(16).fill(item),
    Array(17).fill(item),
    [{ documentId: "" }],
    [{ ...item, quote: "" }],
    [{ ...item, note: "Detail" }],
  ]) {
    expect(owner.schema.safeParse({ annotations }).success).toBe(
      ordinary.schema.safeParse({ annotations }).success,
    );
  }
});

async function cite(
  f: ReturnType<typeof fixture>,
  documentId: string,
  quote?: string,
  context: ToolContext = ctx,
) {
  const result = await f.cite.invoke(
    { annotations: [{ documentId, ...(quote ? { quote } : {}) }] },
    context,
  );
  if (result.kind !== "annotate.batch") throw Error("Unexpected result");
  return result.items[0];
}

it("keeps the picture exception live when owner citation guidance replaces the usual schema", () => {
  let enabled = false;
  const hints = ownerRecallCitations(() => enabled);
  const quoteHelp = () => hints.schema.shape.annotations.element.shape.quote.description;
  expect(quoteHelp()).not.toContain("caption");
  enabled = true;
  expect(quoteHelp()).toContain("caption");
  expect(hints.schema.shape.annotations.element.shape.documentId.description).toContain("OPEN");
  enabled = false;
  expect(quoteHelp()).not.toContain("caption");
});

it("suppresses progress even if a protected request fails before obtaining any receipt", async () => {
  const { port, citationReads } = fixture(512, undefined, false);
  const tool = createAnnotateManyTool({ port, citationReads, checkOwnerQuotes: () => true });
  const progress: unknown[] = [];
  const owner = {
    ...ctx,
    caller: { kind: "operator" as const },
    priorRecallIds: new Set(["unread"]),
  };
  const args = { annotations: [{ documentId: "unread", quote: "Prism assembly" }] };
  expect(
    await tool.invoke(args, {
      ...owner,
      onChildStart: (e) => progress.push(e),
      onChildResult: (e) => progress.push(e),
    }),
  ).toMatchObject({ items: [{ code: "citation_read_required" }] });
  expect(progress).toEqual([]);
  expect(tool.summarize?.(args)).toBe("1 citation");
});

it("records a matching search-only quote without creating a receipt or rechecking originals", async () => {
  const { port, citationReads } = fixture(512, undefined, false);
  const owner = { ...ctx, caller: { kind: "operator" as const } };
  let checks = 0;
  const tool = {
    ...createAnnotateManyTool({
      port,
      citationReads,
      checkOwnerQuotes: () => true,
      originalsCurrent: () => {
        checks++;
        return false;
      },
    }),
    ...ownerRecallCitations(),
  };
  const args = { annotations: [{ documentId: "search", quote: "Prism assembly" }] };
  expect(await tool.invoke(args, owner)).toMatchObject({ items: [{ kind: "annotate.recorded" }] });
  expect(citationReads.snapshot(owner)).toEqual([]);
  expect(await tool.invoke(args, { ...owner, requireCitationRead: true })).toMatchObject({
    items: [{ code: "citation_read_required" }],
  });
  expect(checks).toBe(0);
});

it.each(["current", "removed", "replaced", "forgotten", "already-off"] as const)(
  "pins only the freshly fetched original from a prior recall through publication (%s)",
  async (variant) => {
    const { port: base, citationReads } = fixture(512, undefined, false);
    const port: DocumentPort = {
      async fetch(id, options) {
        const row = (await base.fetch(id, options))!;
        const documentId = row.ref.documentId;
        return {
          ...row,
          document:
            documentId === "page"
              ? { content: "Prism assembly is complete.", knowledgeContext: { kind: "wiki" } }
              : row.document,
          readSnapshot: {
            documentId,
            version: "one",
            sourceRevision: "fresh",
            ...(documentId === "root" ? { fullPageAuthorityVersion: "authority" } : {}),
          },
        };
      },
    };
    const fetch = createFetchManyTool({ port, citationReads });
    const documents = ["prism", "wiki:prism", "root"].map((documentId) => ({
      documentId,
      maxContentChars: 17,
    }));
    await fetch.invoke({ documents }, ctx);
    const checks: string[][] = [];
    const progress: unknown[] = [];
    let visible = true;
    const tool = createAnnotateManyTool({
      port,
      citationReads,
      checkOwnerQuotes: () => variant !== "already-off",
      originalsCurrent(rows) {
        checks.push(rows.map(({ documentId }) => documentId));
        return visible && rows.every((r) => r.documentId === "prism" && r.revision === "fresh");
      },
    });
    const publication: NonNullable<ToolContext["citationPublication"]> = {};
    const annotations = ["prism", "wiki:prism", "root", "search", "unread"].map((documentId) => ({
      documentId,
      quote: "Prism assembly",
    }));
    const result = await tool.invoke(
      { annotations },
      {
        ...ctx,
        caller: { kind: "operator" },
        priorRecallIds: new Set(["prism", "page", "root", "unread"]),
        citationPublication: publication,
        onChildResult: (event) => progress.push(event),
      },
    );
    expect(checks).toEqual([]);
    if (variant === "removed") visible = false;
    if (variant === "replaced") await fetch.invoke({ documents: [{ documentId: "prism" }] }, ctx);
    if (variant === "forgotten") citationReads.forgetTurn(ctx);
    publication.check?.();
    const error = { kind: "error", code: "citation_read_required" };
    const ok = { kind: "annotate.recorded" };
    expect(result).toMatchObject({
      items: [variant === "current" || variant === "already-off" ? ok : error, ok, ok, ok, error],
    });
    expect(checks).toEqual(
      variant === "current" || variant === "removed" || variant === "already-off"
        ? [["prism"]]
        : [],
    );
    expect(progress).toEqual([]);
  },
);

it.each(["current", "removed", "withdrawn", "replaced", "failure", "off", "cancelled"] as const)(
  "rechecks recalled originals after the last child resolves (%s)",
  async (variant) => {
    const { port, citationReads } = fixture(512, undefined, false);
    const owner = { ...ctx, caller: { kind: "operator" as const } };
    let finished = false;
    const controller = new AbortController();
    const ids = ["prism", "lens"];
    expect(citationReads.requireSurveyReads(owner, ids)).toBe(true);
    const read = (documentId: string, revision: string) => {
      const doc = {
        document: { content: "Prism assembly" },
        ref: { documentId, sourceId: "fixture", sourceType: "fixture" },
        readSnapshot: { documentId, version: "one", sourceRevision: revision },
      };
      citationReads.record(
        owner,
        doc,
        true,
        undefined,
        () => documentId !== "prism" || variant !== "withdrawn" || !finished,
      );
    };
    for (const id of ids) read(id, "original-revision");
    const checks: string[][] = [];
    const progress: unknown[] = [];
    const tools = buildBuiltinTools({
      ports: {
        document: {
          ...port,
          async fetch(id, options) {
            const result = await port.fetch(id, options);
            if (id === "search") {
              // Both originals have resolved before this sibling. Withdraw
              // one while the enclosing batch is still awaiting the fetch.
              await new Promise<void>((resolve) => setImmediate(resolve));
              finished = true;
              if (variant === "cancelled") controller.abort();
              if (variant === "replaced") read("prism", "other-revision");
            }
            return result;
          },
        },
        search: {
          async search({ query }) {
            return { query, durationMs: 0, results: [] };
          },
          originalsCurrent(rows) {
            checks.push(rows.map(({ documentId }) => documentId));
            if (variant === "failure") throw Error("no private detail in the result");
            return rows.every(
              ({ documentId, revision, sourceId }) =>
                revision === "original-revision" &&
                sourceId === "fixture" &&
                !(variant === "removed" && finished && documentId === "prism"),
            );
          },
        },
      },
      checkOwnerQuotes: () => variant !== "off" || !finished,
      citationReads,
    });
    const tool = tools.find((t) => t.name === "annotate_many")!;
    const result = await tool.invoke(
      {
        annotations: [...ids, "search"].map((documentId) => ({
          documentId,
          quote: "Prism assembly",
        })),
      },
      {
        ...owner,
        abortSignal: controller.signal,
        onChildStart: (event) => progress.push(event),
        onChildResult: (event) => progress.push(event),
      },
    );
    expect(finished).toBe(true);
    expect(progress).toEqual([]);
    const error = { kind: "error", code: "citation_read_required" };
    const ok = { kind: "annotate.recorded" };
    expect(result).toMatchObject({
      items: [
        variant === "current" ? ok : error,
        ["failure", "off", "cancelled"].includes(variant) ? error : ok,
        ok,
      ],
    });
    if (variant === "current") expect(checks).toEqual([ids]);
    expect(JSON.stringify(result)).not.toMatch(/private detail|original-revision|other-revision/);
  },
);

it("does not expand a body-only excerpt through a citation card, including after a second span", async () => {
  const f = fixture();
  const fetch = f.port.fetch.bind(f.port);
  f.port.fetch = async (key) => {
    const row = (await fetch(key))!;
    return {
      ...row,
      ref: {
        ...row.ref,
        title: "Other work",
        url: "https://example.org/extra",
        people: ["Another party"],
        appUrl: "https://example.org/extra",
        snippet: "Outside the range.",
      },
    };
  };
  const row = (await f.port.fetch("sample"))!;
  const valid = () => true;
  f.citationReads.requireSurveyReads(ctx, ["sample"]);
  for (const offset of [0, 28])
    f.citationReads.record(ctx, row, false, { offset, length: 14, bodyOnly: true }, valid);
  expect(f.citationReads.snapshot(ctx)[0]!.spans).toEqual([
    { offset: 0, length: 14 },
    { offset: 28, length: 14 },
  ]);
  const item = await cite(f, "sample", "Prism assembly", { ...ctx, caller: { kind: "operator" } });
  expect(item?.kind).toBe("annotate.recorded");
  if (item?.kind !== "annotate.recorded") throw Error("citation");
  expect(item.ref).toEqual({ documentId: "sample", sourceId: "fixture", sourceType: "fixture" });
  f.citationReads.record(ctx, row, true);
  expect(await cite(f, "sample", "Prism assembly")).toMatchObject({ ref: { title: "Other work" } });
});

it("reveals a source revision only to same-turn deduplication after a body reaches the caller", () => {
  const reads = new CitationReads(1);
  const result = (id: string, version = "v") => ({
    document: { content: "Full text" },
    ref: { documentId: id, sourceId: "source", sourceType: "fixture" },
    readSnapshot: { documentId: id, version, sourceRevision: "host-only" },
  });
  const check = () => reads.deliveredSourceRevision(ctx, "one");
  const callbacks: Array<() => void> = [];
  const staged = {
    ...ctx,
    deliverDocumentRead: (_id: string, commit: () => void) => callbacks.push(commit),
  };
  expect(reads.pinOriginal(ctx, "one", result("one").readSnapshot)).toBeUndefined();
  reads.record(ctx, result("one"), false, { offset: 0, length: 0 });
  expect(check()).toBeUndefined();
  reads.record(staged, result("one"), false, { offset: 0, length: 4 });
  expect(check()).toBeUndefined();
  callbacks[0]!();
  expect(check()).toBe("host-only");
  const pending = reads.pinOriginal(ctx, "one");
  expect(pending?.revision).toBe("host-only");
  expect(pending?.current()).toBe(true);
  expect(reads.deliveredSourceRevision(ctx, "one", "whole")).toBeUndefined();
  expect(reads.deliveredSourceRevision({ ...ctx, sessionId: "parallel" }, "one")).toBeUndefined();
  expect(JSON.stringify(reads.snapshot(ctx))).not.toContain("host-only");
  reads.record(ctx, result("one", "newer"), false);
  expect(pending?.current()).toBe(false);
  expect(check()).toBeUndefined();
  reads.record(ctx, result("one", "newer"), true);
  expect(check()).toBe("host-only");
  expect(reads.deliveredSourceRevision(ctx, "one", "whole")).toBe("host-only");
  reads.record(ctx, result("two"), true);
  expect(check()).toBeUndefined();
});

it("requires a fresh delivered read after a survey for both exact quotes and notes", async () => {
  const f = fixture(1, undefined, false);
  const reads = f.citationReads;
  const quote = "Prism assembly";
  expect(reads.requireSurveyReads(ctx, ["original", "original"])).toBe(true);
  expect(reads.snapshot(ctx)).toEqual([]);
  for (const text of [quote, undefined])
    expect(await cite(f, "original", text)).toMatchObject({ code: "citation_read_required" });
  await f.fetch.invoke({ documents: [{ documentId: "original" }] }, ctx);
  expect(reads.requireSurveyReads(ctx, ["original"])).toBe(true);
  expect(await cite(f, "original", quote)).toMatchObject({ kind: "annotate.recorded" });
  f.change();
  expect(await cite(f, "original", quote)).toMatchObject({ code: "citation_read_required" });
  await f.fetch.invoke({ documents: [{ documentId: "other" }] }, ctx);
  expect(await cite(f, "original", quote)).toMatchObject({ code: "citation_read_required" });
  expect(reads.requiresRead({ ...ctx, messageId: "different" }, "original")).toBe(false);
  reads.forgetTurn(ctx);
  expect(reads.requiresRead(ctx, "original")).toBe(false);
});

it("reserves a survey together and never evicts another active turn to fit it", () => {
  const reads = new CitationReads();
  const candidates = Array.from({ length: 255 }, (_, i) => "candidate" + i);
  expect(reads.requireSurveyReads(ctx, candidates)).toBe(true);
  expect(reads.requireSurveyReads(ctx, ["x", "y"])).toBe(false);
  expect(reads.requiresRead(ctx, "x")).toBe(false);
  expect(reads.requireSurveyReads({ ...ctx, abortSignal: AbortSignal.abort() }, ["x"])).toBe(false);
  expect(reads.requireSurveyReads(ctx, ["y", "candidate0"])).toBe(true);
  for (let i = 1; i < 512; i++)
    expect(reads.requireSurveyReads({ ...ctx, messageId: String(i) }, ["a"])).toBe(true);
  const last = { ...ctx, messageId: "last" };
  expect(reads.requireSurveyReads(last, ["a"])).toBe(false);
  expect(reads.requiresRead(ctx, "y")).toBe(true);
  reads.forgetTurn(ctx);
  expect(reads.requireSurveyReads(last, ["a"])).toBe(true);
});

it("binds recalled owner citations to delivered spans while leaving ordinary search-only citations unchanged", async () => {
  const f = fixture(512, undefined, false);
  const tools = buildBuiltinTools({
    ports: {
      document: f.port,
      search: {
        async search({ query }) {
          return { query, durationMs: 0, results: [] };
        },
      },
    },
    citationReads: f.citationReads,
  });
  const owner = {
    ...f,
    fetch: tools.find((t) => t.name === "fetch_many")!,
    cite: tools.find((t) => t.name === "annotate_many")!,
  };
  const pending: (() => void)[] = [];
  const recall: ToolContext = {
    ...ctx,
    caller: { kind: "operator" },
    abortSignal: new AbortController().signal,
    // Empty hints still mean the first page came from recall.
    recallSnippets: new Map(),
    deliverRecallRead: (commit) => pending.push(commit),
  };
  const nextTool = { ...ctx, abortSignal: new AbortController().signal };
  const args = { documents: [{ documentId: "original", maxContentChars: 27 }] };
  expect(await owner.fetch.invoke(args, recall)).toMatchObject({ items: [{ kind: "document" }] });
  expect(f.citationReads.requiresRead(ctx, "original")).toBe(false);
  // The parent has passed final authorization. Delivery may still be clipped.
  expect(f.citationReads.requireSurveyReads(ctx, ["original"])).toBe(true);
  expect(f.citationReads.snapshot(ctx)).toEqual([]);
  expect(await cite(owner, "original", "Prism assembly", nextTool)).toMatchObject({
    code: "citation_read_required",
  });
  pending[0]!();
  expect(f.citationReads.snapshot(ctx)).toEqual([
    { documentId: "original", version: "one", full: false, spans: [{ offset: 0, length: 27 }] },
  ]);
  expect(await cite(owner, "original", "Prism assembly", nextTool)).toMatchObject({
    kind: "annotate.recorded",
  });
  for (const quote of [undefined, " ", "Prism maintenance is complete.", "Calibration is planned."])
    expect(await cite(owner, "original", quote, nextTool)).toMatchObject({
      code: "citation_read_required",
    });
  expect(await cite(owner, "unrelated", undefined, nextTool)).toMatchObject({
    kind: "annotate.recorded",
  });
  // Ordinary explicit paging adds coverage without dropping the check.
  await owner.fetch.invoke(
    { documents: [{ documentId: "original", contentOffset: 28 }] },
    nextTool,
  );
  expect(await cite(owner, "original", "Calibration is planned.", nextTool)).toMatchObject({
    kind: "annotate.recorded",
  });
  expect(await cite(owner, "original", undefined, nextTool)).toMatchObject({
    code: "citation_read_required",
  });
  f.change("Prism assembly is complete. Calibration was cancelled.");
  expect(await cite(owner, "original", "Prism assembly", nextTool)).toMatchObject({
    code: "citation_read_required",
  });
  await owner.fetch.invoke({ documents: [{ documentId: "original" }] }, nextTool);
  pending[0]!(); // A duplicate callback must not overwrite the newer read.
  expect(await cite(owner, "original", undefined, nextTool)).toMatchObject({
    kind: "annotate.recorded",
  });
  expect(await cite(owner, "original", "Calibration was cancelled.", nextTool)).toMatchObject({
    kind: "annotate.recorded",
  });
  expect(await cite(owner, "original", "Calibration is planned.", nextTool)).toMatchObject({
    code: "citation_read_required",
  });
  f.hide();
  expect(await cite(owner, "original", "Prism assembly", nextTool)).toMatchObject({
    code: "document_not_found",
  });
});

it("keeps canonical recall checks after eviction and isolates a fresh read in another turn", async () => {
  const f = fixture(1, undefined, false);
  const recall = { ...ctx, recallSnippets: new Map<string, string>() };
  await f.fetch.invoke({ documents: [{ documentId: "wiki:prism" }] }, recall);
  expect(await cite(f, "page")).toMatchObject({ kind: "annotate.recorded" });
  expect(await cite(f, "page", "Invented quote")).toMatchObject({ code: "citation_read_required" });
  f.change();
  expect(await cite(f, "wiki:prism")).toMatchObject({ code: "citation_read_required" });
  await f.fetch.invoke({ documents: [{ documentId: "other" }] }, ctx);
  expect(await cite(f, "page", "Prism assembly")).toMatchObject({ code: "citation_read_required" });
  for (const separate of [
    { ...ctx, messageId: "next" },
    { ...ctx, sessionId: "another" },
  ]) {
    expect(f.citationReads.snapshot(separate)).toEqual([]);
    expect(f.citationReads.requiresRead(separate, "page")).toBe(false);
    await f.fetch.invoke(
      { documents: [{ documentId: "page", contentOffset: 28 }] },
      { ...separate, recallSnippets: new Map() },
    );
    expect(await cite(f, "page", "Prism assembly", separate)).toMatchObject({
      code: "citation_read_required",
    });
    expect(await cite(f, "page", "Calibration is planned.", separate)).toMatchObject({
      kind: "annotate.recorded",
    });
    f.citationReads.forgetTurn(separate);
    expect(f.citationReads.snapshot(separate)).toEqual([]);
    expect(f.citationReads.requiresRead(separate, "page")).toBe(false);
  }
  expect(f.citationReads.requiresRead(ctx, "page")).toBe(true);
});

it("cannot publish an abandoned recall or return a body without a verifiable snapshot", async () => {
  const f = fixture(512, undefined, false);
  const pending: (() => void)[] = [];
  const request = { documents: [{ documentId: "original" }] };
  const recall: ToolContext = {
    ...ctx,
    recallSnippets: new Map(),
    deliverRecallRead: (commit) => pending.push(commit),
  };
  expect(
    await f.fetch.invoke(request, { ...recall, abortSignal: AbortSignal.abort() }),
  ).toMatchObject({ items: [{ kind: "error", code: "recall_unavailable" }] });
  expect(pending).toHaveLength(0);
  await f.fetch.invoke(request, recall);
  f.citationReads.forgetTurn(ctx);
  pending[0]!();
  expect(f.citationReads.snapshot(ctx)).toEqual([]);
  expect(f.citationReads.requiresRead(ctx, "original")).toBe(false);
  const port: DocumentPort = {
    fetch: async (documentId) => ({
      ref: { documentId, sourceId: "fixture", sourceType: "fixture" },
      document: { id: documentId, content: "Private draft" },
    }),
  };
  const fetch = createFetchManyTool({ port, citationReads: f.citationReads });
  const denied = await fetch.invoke(request, recall);
  expect(denied).toMatchObject({ items: [{ kind: "error", code: "recall_unavailable" }] });
  expect(JSON.stringify(denied)).not.toContain("Private draft");
  expect(await fetch.invoke(request, ctx)).toMatchObject({ items: [{ kind: "document" }] });
});

it("refuses further recall bodies at capacity without evicting live protections", async () => {
  const f = fixture(1, undefined, false);
  const recall = { ...ctx, recallSnippets: new Map<string, string>() };
  for (let i = 0; i < 256; i++) {
    const result = await f.port.fetch(String(i));
    expect(f.citationReads.record(recall, result!, true)).toBe(true);
  }
  const request = { documents: [{ documentId: "overflow" }] };
  expect(await f.fetch.invoke(request, recall)).toMatchObject({
    items: [{ code: "recall_unavailable" }],
  });
  expect(await cite(f, "0")).toMatchObject({ code: "citation_read_required" });
  expect(await cite(f, "255")).toMatchObject({ kind: "annotate.recorded" });
  f.citationReads.forgetTurn(ctx);
  expect(await f.fetch.invoke(request, recall)).toMatchObject({ items: [{ kind: "document" }] });
});

it("keeps focused proofs private and turn-bound across paging, eviction and failed captures", async () => {
  const reads = new CitationReads(1);
  const proofs = new Map([["selector", "proof"]]);
  const port: DocumentPort = {
    fetch: async (documentId) => ({
      ref: { documentId, sourceType: "fixture", sourceId: "fixture" },
      document: { id: documentId, content: "A bounded page." },
      readSnapshot: { documentId, version: "1", focusedAuthorities: proofs },
    }),
  };
  const fetch = createFetchManyTool({ port, citationReads: reads });
  const request = { documents: [{ documentId: "page", maxContentChars: 9 }] };
  const aborted = await fetch.invoke(request, { ...ctx, abortSignal: AbortSignal.abort() });
  expect(aborted).toMatchObject({ items: [{ code: "focus_unavailable" }] });
  expect(JSON.stringify(aborted)).not.toContain("bounded");
  expect(reads.requiresRead(ctx, "page")).toBe(false);
  const result = await fetch.invoke(request, ctx);
  expect(result).toMatchObject({ items: [{ kind: "document" }] });
  expect(JSON.stringify([result, reads.snapshot(ctx)])).not.toMatch(/selector|proof/u);
  expect(reads.focusedReferences(ctx)?.("page")).toEqual(["selector"]);
  expect(reads.pinOriginal(ctx, "page")).toBeUndefined();
  const followUp = { ...ctx, priorRecallIds: new Set(["page"]) };
  expect(reads.pinOriginal(followUp, "page")).toBeUndefined();
  expect(reads.focusedReferences({ ...ctx, messageId: "next" })).toBeUndefined();
  const fresh = (await port.fetch("page"))!;
  expect(reads.resolve(ctx, fresh, "bounded")).toEqual({ quote: "bounded" });
  expect(reads.resolve(ctx, fresh, "page")).toBeNull();
  proofs.set("selector", "other");
  expect(reads.resolve(ctx, fresh, "bounded")).toBeNull();
  reads.record(ctx, (await port.fetch("other"))!, true);
  expect(reads.resolveDetailed(ctx, fresh)).toMatchObject({ ok: false, reason: "unread" });
  const ordinary = { ...fresh, readSnapshot: { documentId: "page", version: "1" } };
  expect(reads.record(ctx, ordinary, true)).toBe(true);
  expect(reads.resolveDetailed(ctx, ordinary)).toMatchObject({ ok: false, reason: "changed" });
  proofs.set("selector", "proof");
  expect(reads.resolve(ctx, fresh)).toEqual({});
  const late = createAnnotateManyTool({
    citationReads: reads,
    port: {
      async fetch() {
        reads.forgetTurn(ctx);
        return ordinary;
      },
    },
  });
  expect(await late.invoke({ annotations: [{ documentId: "page" }] }, ctx)).toMatchObject({
    items: [{ code: "citation_read_required" }],
  });
  expect(reads.focusedReferences(ctx)).toBeUndefined();
  expect(reads.requiresRead(ctx, "page")).toBe(false);
});

it("cannot replace a live proof or reactivate a forgotten turn while awaiting model delivery", async () => {
  const f = fixture(512, undefined, false);
  const page = (await f.port.fetch("page"))!;
  const packet = (proof: string) => ({
    ...page,
    readSnapshot: { ...page.readSnapshot!, focusedAuthorities: new Map([["claim", proof]]) },
  });
  const pending: Array<() => void> = [];
  const delayed: ToolContext = {
    ...ctx,
    deliverDocumentRead: (_, commit) => pending.push(commit),
  };
  const reads = f.citationReads;
  reads.record(ctx, packet("old"), false, { offset: 0, length: 14 });
  reads.record(delayed, packet("fresh"), true);
  expect(reads.resolve(ctx, packet("fresh"))).toBeNull();
  expect(reads.resolve(ctx, packet("old"), "Prism assembly")).toEqual({ quote: "Prism assembly" });
  expect(reads.resolve(ctx, packet("old"))).toBeNull();
  pending[0]!();
  expect(reads.resolve(ctx, packet("fresh"))).toEqual({});
  reads.record(delayed, page, true);
  reads.forgetTurn(ctx);
  pending[1]!();
  expect(reads.snapshot(ctx)).toEqual([]);
  expect(reads.requiresRead(ctx, "page")).toBe(false);
});

it.each(["pending", "delivered"])(
  "bounds %s focused receipts per page and per turn without dropping previous requirements",
  async (stage) => {
    const reads = new CitationReads();
    const f = fixture();
    const turn: ToolContext = stage === "pending" ? { ...ctx, deliverDocumentRead: () => {} } : ctx;
    const packet = async (id: string, offset: number) => {
      const page = (await f.port.fetch(id))!;
      const focusedAuthorities = new Map(
        Array.from({ length: 8 }, (_, i) => [String(i + offset), "proof"] as const),
      );
      return { ...page, readSnapshot: { ...page.readSnapshot!, focusedAuthorities } };
    };
    for (const page of ["one", "two", "three", "four"]) {
      expect(reads.record(turn, await packet(page, 0), true)).toBe(true);
      expect(reads.record(turn, await packet(page, 8), true)).toBe(true);
      expect(reads.record(turn, await packet(page, 9), true)).toBe(false);
      expect(reads.focusedReferences(ctx)?.(page)).toHaveLength(stage === "pending" ? 0 : 16);
    }
    expect(reads.record(ctx, await packet("five", 0), true)).toBe(false);
    expect(reads.requiresRead(ctx, "five")).toBe(false);
    expect(reads.record(ctx, await packet("one", 0), true)).toBe(true);
    reads.forgetTurn(ctx);
    expect(reads.record(ctx, await packet("five", 0), true)).toBe(true);
  },
);

it("an annotation delayed beyond cleanup cannot downgrade a recalled document to a search hit", async () => {
  const f = fixture(512, undefined, false);
  const current = (await f.port.fetch("original"))!;
  f.citationReads.record({ ...ctx, recallSnippets: new Map() }, current, true);
  const late = createAnnotateManyTool({
    citationReads: f.citationReads,
    port: {
      async fetch() {
        f.citationReads.forgetTurn(ctx);
        return current;
      },
    },
  });
  expect(await late.invoke({ annotations: [{ documentId: "original" }] }, ctx)).toMatchObject({
    items: [{ code: "citation_read_required" }],
  });
});

it("requires an actual explicit read, not annotate's hidden fetch or a wiki's references", async () => {
  const f = fixture();
  expect(await cite(f, "original")).toMatchObject({
    kind: "error",
    code: "citation_read_required",
  });
  expect(await cite(f, "original")).toMatchObject({
    kind: "error",
    code: "citation_read_required",
  });
  await f.fetch.invoke({ documents: [{ documentId: "wiki:prism" }] }, ctx);
  expect(await cite(f, "page")).toMatchObject({ kind: "annotate.recorded" });
  expect(await cite(f, "original")).toMatchObject({
    kind: "error",
    code: "citation_read_required",
  });
});
it("cites a picture for its description, and never as the document's own words", async () => {
  const f = fixture(512, "harbour.png", true, {
    text: "A red kite over a harbour.",
    model: "vision-1",
    createdAt: "2026-03-05T10:00:00.000Z",
  });
  expect(await cite(f, "original", "A red kite over a harbour.")).toMatchObject({
    code: "citation_read_required",
  });
  await f.fetch.invoke({ documents: [{ documentId: "original" }] }, ctx);
  for (const quote of [
    "red kite  over a harbour",
    "a red kite, over a harbour",
    `${CAPTION_LABEL} A red kite over a harbour.`,
  ]) {
    const result = await f.cite.invoke(
      { annotations: [{ documentId: "original", quote, quoteAuthor: "You", note: "The kite" }] },
      ctx,
    );
    if (result.kind !== "annotate.batch") throw Error("Unexpected result");
    const [cited] = result.items;
    expect(cited).toMatchObject({
      kind: "annotate.recorded",
      documentId: "original",
      note: "The kite",
    });
    expect((cited as { quote?: string }).quote).toBeUndefined();
    expect((cited as { quoteAuthor?: string }).quoteAuthor).toBeUndefined();
    expect((cited as { quoteIsSelf?: boolean }).quoteIsSelf).toBeUndefined();
  }
  expect(await cite(f, "original", "harbour.png")).toMatchObject({ quote: "harbour.png" });
  expect(await cite(f, "original", "A blue kite")).toMatchObject({ kind: "error" });
});
it("ties a partial read to the caption it saw, without treating that caption as source text", async () => {
  const photo = { text: "Painted cliffs", model: "vision-1", createdAt: "2026-03-05T10:00:00Z" };
  const f = fixture(512, "The coast at dusk.", true, photo);
  const first = (await f.port.fetch("original"))!;
  const span = { offset: 0, length: 9 };
  const original = { ...first, document: { content: "The coast at dusk." } };
  f.citationReads.record(ctx, original, false, span);
  const missing = { code: "citation_read_required" };
  expect(await cite(f, "original", photo.text)).toMatchObject(missing);
  expect(await cite(f, "original", "The coast")).toMatchObject({ quote: "The coast" });
  f.citationReads.record(ctx, first, false, span);
  expect(await cite(f, "original", photo.text)).toMatchObject({
    kind: "annotate.recorded",
    quote: undefined,
  });
  photo.text = "A distant sail";
  expect(await cite(f, "original", photo.text)).toMatchObject(missing);
  expect(await cite(f, "original", "dusk")).toMatchObject(missing);
});

it("drops a quote of the description also where no read is required first", async () => {
  const f = fixture(512, "A harbour.", true, {
    text: "A red kite over a harbour.",
    model: "vision-1",
    createdAt: "2026-03-05T10:00:00.000Z",
  });
  const tool = createAnnotateManyTool({ port: { ...f.port, requiresCitationRead: false } });
  const result = await tool.invoke(
    {
      annotations: [
        { documentId: "original", quote: "A red kite" },
        { documentId: "original", quote: "A harbour." },
      ],
    },
    ctx,
  );
  if (result.kind !== "annotate.batch") throw Error("Unexpected result");
  expect(result.items.map((item) => (item as { quote?: string }).quote)).toEqual([
    undefined,
    "A harbour.",
  ]);
});
it("rechecks revision, privacy and turn isolation before recording", async () => {
  const f = fixture();
  await f.fetch.invoke({ documents: [{ documentId: "original" }] }, ctx);
  expect(await cite(f, "original")).toMatchObject({ kind: "annotate.recorded" });
  expect(await cite(f, "original", undefined, { ...ctx, messageId: "next" })).toMatchObject({
    code: "citation_read_required",
  });
  expect(await cite(f, "original", undefined, { ...ctx, sessionId: "other" })).toMatchObject({
    code: "citation_read_required",
  });
  f.change();
  expect(await cite(f, "original")).toMatchObject({ code: "citation_read_required" });
  f.hide();
  expect(await cite(f, "original")).toMatchObject({ code: "document_not_found" });
});
it("accepts only exact quotes inside a returned bounded span", async () => {
  const f = fixture();
  const result = await f.fetch.invoke(
    { documents: [{ documentId: "original", maxContentChars: 27 }] },
    ctx,
  );
  expect(result).toMatchObject({
    kind: "document.batch",
    items: [
      {
        document: {
          content: "Prism assembly is complete.",
          contentRange: { truncated: true, returnedCharacters: 27 },
        },
      },
    ],
  });
  expect(await cite(f, "original")).toMatchObject({ code: "citation_read_required" });
  expect(await cite(f, "original", "Calibration is planned.")).toMatchObject({
    code: "citation_read_required",
  });
  expect(await cite(f, "original", "Prism assembly is complete.")).toMatchObject({
    kind: "annotate.recorded",
  });
});
it("recovers an invalid reconstructed quote only within an actual current read", async () => {
  const f = fixture(512, "Prism assembly is complete.\n> Calibration is planned.");
  const reconstructed = "Prism assembly is complete. Calibration is planned.";
  await f.fetch.invoke({ documents: [{ documentId: "original" }] }, ctx);
  for (let attempt = 0; attempt < 2; attempt++) {
    expect(await cite(f, "original", reconstructed)).toMatchObject({
      kind: "error",
      code: "citation_read_required",
      message: expect.stringContaining("Correct the quote rather than repeating it unchanged"),
    });
  }
  expect(await cite(f, "original", "> Calibration is planned.")).toMatchObject({
    kind: "annotate.recorded",
    quote: "> Calibration is planned.",
  });
  expect(await cite(f, "original")).toMatchObject({ kind: "annotate.recorded" });
  f.change();
  expect(await cite(f, "original")).toMatchObject({ code: "citation_read_required" });

  const partial = fixture();
  await partial.fetch.invoke({ documents: [{ documentId: "original", maxContentChars: 27 }] }, ctx);
  expect(await cite(partial, "original")).toMatchObject({ code: "citation_read_required" });
});
it("evicts bounded receipts safely and preserves mixed batch order", async () => {
  const f = fixture(1);
  await f.fetch.invoke({ documents: [{ documentId: "a" }] }, ctx);
  await f.fetch.invoke({ documents: [{ documentId: "b" }] }, ctx);
  const result = await f.cite.invoke(
    { annotations: [{ documentId: "a" }, { documentId: "b" }] },
    ctx,
  );
  expect(result).toMatchObject({
    kind: "annotate.batch",
    items: [{ code: "citation_read_required" }, { kind: "annotate.recorded", documentId: "b" }],
  });
});

it("shares actual read receipts through the public tool registry", async () => {
  const f = fixture();
  const tools = buildBuiltinTools({
    ports: {
      document: f.port,
      search: {
        async search(input) {
          return { query: input.query, durationMs: 0, results: [] };
        },
      },
    },
  });
  const fetch = tools.find((tool) => tool.name === "fetch_many")!;
  const annotate = tools.find((tool) => tool.name === "annotate_many")!;
  const args = { annotations: [{ documentId: "page" }] };
  expect(await annotate.invoke(args, ctx)).toMatchObject({
    items: [{ code: "citation_read_required" }],
  });
  await fetch.invoke({ documents: [{ documentId: "wiki:prism" }] }, ctx);
  expect(await annotate.invoke(args, ctx)).toMatchObject({
    items: [{ kind: "annotate.recorded" }],
  });
});

it("validates supplied full-read quotes without requiring a quote for full reads", async () => {
  const f = fixture();
  await f.fetch.invoke({ documents: [{ documentId: "original" }] }, ctx);
  expect(await cite(f, "original")).toMatchObject({ kind: "annotate.recorded" });
  expect(await cite(f, "original", "Calibration is planned.")).toMatchObject({
    kind: "annotate.recorded",
  });
  expect(await cite(f, "original", "Calibration is complete.")).toMatchObject({
    code: "citation_read_required",
  });
});

it("resolves whitespace-only quotes to the exact original observed text", async () => {
  const original = "Calibration\r\n  is\u00a0ready.";
  const f = fixture(512, original);
  await f.fetch.invoke({ documents: [{ documentId: "original" }] }, ctx);
  expect(await cite(f, "original", "Calibration is ready.")).toMatchObject({
    kind: "annotate.recorded",
    quote: original,
  });
  expect(await cite(f, "original", "Calibration ready.")).toMatchObject({
    code: "citation_read_required",
  });
  f.change();
  expect(await cite(f, "original", "Calibration is ready.")).toMatchObject({
    code: "citation_read_required",
  });
});
it("refuses ambiguous whitespace matches and unseen spans without expanding read authority", async () => {
  const f = fixture(512, "Ready\n now. Ready\t now. Unseen\n material.");
  expect(await cite(f, "original", "Ready now.")).toMatchObject({ code: "citation_read_required" });
  await f.fetch.invoke({ documents: [{ documentId: "original", maxContentChars: 23 }] }, ctx);
  expect(await cite(f, "original", "Ready now.")).toMatchObject({ code: "citation_read_required" });
  expect(await cite(f, "original", "Unseen material.")).toMatchObject({
    code: "citation_read_required",
  });
  // An exact quote still has its original explicit authority, even if another
  // whitespace-equivalent passage exists elsewhere.
  expect(await cite(f, "original", "Ready\n now.")).toMatchObject({
    kind: "annotate.recorded",
    quote: "Ready\n now.",
  });
});
it("returns only the unique bounded passage and deduplicates overlapping read spans", async () => {
  const f = fixture(512, "Intro. Ready\n now. Other material.");
  await f.fetch.invoke({ documents: [{ documentId: "original", maxContentChars: 19 }] }, ctx);
  await f.fetch.invoke({ documents: [{ documentId: "original", maxContentChars: 19 }] }, ctx);
  expect(await cite(f, "original", "Ready now.")).toMatchObject({
    kind: "annotate.recorded",
    quote: "Ready\n now.",
  });
});

it("retains full page authority only for a complete same-version read while citations stay byte-bound", () => {
  const reads = new CitationReads();
  const result = {
    ref: { documentId: "page", sourceId: "brain-knowledge", sourceType: "brain-knowledge" },
    document: { content: "Revision banner.\nActual paragraph." },
    readSnapshot: { documentId: "page", version: "one", fullPageAuthorityVersion: "meaning-one" },
  };
  reads.record(ctx, result, false, { offset: 0, length: 10 });
  expect(reads.snapshot(ctx)[0]?.fullPageAuthorityVersion).toBeUndefined();
  reads.record(ctx, result, true);
  expect(reads.snapshot(ctx)[0]?.fullPageAuthorityVersion).toBe("meaning-one");
  reads.record(
    ctx,
    {
      ...result,
      readSnapshot: { ...result.readSnapshot, fullPageAuthorityVersion: "unobserved-proof" },
    },
    false,
    { offset: 0, length: 10 },
  );
  expect(reads.snapshot(ctx)[0]?.fullPageAuthorityVersion).toBe("meaning-one");
  const refreshed = { ...result, readSnapshot: { ...result.readSnapshot, version: "two" } };
  expect(reads.resolve(ctx, refreshed, "Actual paragraph.")).toBeNull();
  reads.record(ctx, refreshed, false, { offset: 0, length: 10 });
  expect(reads.snapshot(ctx)[0]?.fullPageAuthorityVersion).toBeUndefined();
});

it("distinguishes unread and changed receipts without exposing document contents", async () => {
  const f = fixture();
  expect(await cite(f, "original", "invented passage")).toMatchObject({
    code: "citation_read_required",
    message: expect.stringContaining("no current explicit read in this turn"),
  });
  await f.fetch.invoke({ documents: [{ documentId: "original" }] }, ctx);
  f.change();
  expect(await cite(f, "original", "invented passage")).toMatchObject({
    code: "citation_read_required",
    message: expect.stringContaining("changed after its recorded read"),
  });
  f.hide();
  expect(await cite(f, "original", "invented passage")).toMatchObject({
    code: "document_not_found",
  });
});

it("offers note-only recovery for full reads but never for incomplete spans", async () => {
  const full = fixture();
  await full.fetch.invoke({ documents: [{ documentId: "original" }] }, ctx);
  expect(await cite(full, "original", "A different assertion.")).toMatchObject({
    code: "citation_read_required",
    message: expect.stringContaining(
      "omit quote and cite the fully read document with a short note",
    ),
  });
  expect(
    await full.cite.invoke(
      { annotations: [{ documentId: "original", note: "Assembly record." }] },
      ctx,
    ),
  ).toMatchObject({
    items: [{ kind: "annotate.recorded", note: "Assembly record." }],
  });
  const partial = fixture();
  await partial.fetch.invoke({ documents: [{ documentId: "original", maxContentChars: 27 }] }, ctx);
  expect(await cite(partial, "original")).toMatchObject({
    code: "citation_read_required",
    message: expect.stringContaining("Supply an exact quote from the returned span"),
  });
  expect(await cite(partial, "original", "Calibration is planned.")).toMatchObject({
    code: "citation_read_required",
    message: expect.stringContaining("omitting quote does not authorize the unread remainder"),
  });
});

it("stages only the span a bounded fetch can deliver, even with local clock annotations", async () => {
  const content =
    "Prism assembly is complete. " +
    "2029-05-07T12:30:00Z ".repeat(220) +
    "Calibration is planned.";
  const f = fixture(512, content);
  const fetch = createFetchManyTool({
    port: f.port,
    citationReads: f.citationReads,
    defaultMaxContentChars: 16_384,
  });
  const pending: Array<() => void> = [];
  const result = await fetch.invoke(
    { documents: [{ documentId: "original" }] },
    {
      ...ctx,
      timeZone: "America/Chicago",
      structuredReadDelivery: { maxCharacters: 6_000, stage: () => {} },
      deliverDocumentRead: (_id, commit) => pending.push(commit),
    },
  );
  expect(result).toMatchObject({
    items: [
      {
        kind: "document",
        document: {
          contentRange: { offset: 0, truncated: true, nextOffset: expect.any(Number) },
        },
      },
    ],
  });
  expect(pending).toHaveLength(1);
  expect(await cite(f, "original", "Prism assembly is complete.")).toMatchObject({
    code: "citation_read_required",
  });
  pending[0]!();
  expect(await cite(f, "original", "Prism assembly is complete.")).toMatchObject({
    kind: "annotate.recorded",
  });
  expect(await cite(f, "original", "Calibration is planned.")).toMatchObject({
    code: "citation_read_required",
  });
  expect(await cite(f, "original")).toMatchObject({ code: "citation_read_required" });
});

it("diagnoses ambiguous whitespace matches while retaining exact quote acceptance", async () => {
  const f = fixture(512, "Ready\n now. Ready\t now.");
  await f.fetch.invoke({ documents: [{ documentId: "original" }] }, ctx);
  expect(await cite(f, "original", "Ready now.")).toMatchObject({
    code: "citation_read_required",
    message: expect.stringContaining("multiple whitespace-equivalent matches"),
  });
  expect(await cite(f, "original", "Ready\n now.")).toMatchObject({ kind: "annotate.recorded" });
});

it("preserves the compatibility resolver and fails closed without receipt or quoteable body", () => {
  const reads = new CitationReads();
  const result = {
    ref: { documentId: "opaque", sourceId: "fixture", sourceType: "fixture" },
    document: { content: "" },
    readSnapshot: { documentId: "opaque", version: "one" },
  };
  expect(reads.resolveDetailed(ctx, { ...result, readSnapshot: undefined })).toEqual({
    ok: false,
    reason: "unread",
    full: false,
  });
  reads.record(ctx, result, true);
  expect(reads.resolve(ctx, result)).toEqual({});
  expect(reads.resolveDetailed(ctx, result, "")).toEqual({
    ok: false,
    reason: "quote_mismatch",
    full: true,
  });
  expect(reads.resolve(ctx, result, "")).toBeNull();
  const partial = new CitationReads();
  partial.record(ctx, result, false, { offset: 0, length: 0 });
  expect(partial.resolveDetailed(ctx, result, "")).toEqual({
    ok: false,
    reason: "quote_required",
    full: false,
  });
  expect(partial.resolve(ctx, result, "")).toBeNull();
  expect(reads.resolveDetailed(ctx, { ...result, document: {} }, "text")).toEqual({
    ok: false,
    reason: "body_unavailable",
    full: true,
  });
  expect(reads.resolve(ctx, result, "text")).toBeNull();
});

it("records only the located span when reading a long document around a search hit", async () => {
  const excerpt = "The control arm must be calibrated after installation.";
  const text =
    "First line omitted. " + "x".repeat(3000) + "\n" + excerpt + " End. " + "z".repeat(2800);
  const f = fixture(512, text);
  const response = await f.fetch.invoke(
    { documents: [{ documentId: "original", maxContentChars: 512 }] },
    { ...ctx, recallSnippets: new Map([["original", excerpt]]) },
  );
  expect(response).toMatchObject({
    kind: "document.batch",
    items: [
      {
        document: {
          content: expect.stringContaining(excerpt),
          contentRange: { truncated: true, returnedCharacters: 512 },
        },
      },
    ],
  });
  expect(await cite(f, "original", excerpt)).toMatchObject({ kind: "annotate.recorded" });
  expect(await cite(f, "original", "First line omitted.")).toMatchObject({ kind: "error" });
  expect(await cite(f, "original")).toMatchObject({ kind: "error" });
  f.change();
  expect(await cite(f, "original", excerpt)).toMatchObject({ kind: "error" });
});

it("never inserts stale snippet text and gives explicit paging priority", async () => {
  const line = "The register changed at the second inspection.";
  const text = "Existing first paragraph. " + "x".repeat(1500) + line;
  for (const [snippet, offset] of [
    [line, 0],
    ["The police report was never filed.", undefined],
  ] as const) {
    const f = fixture(512, text);
    const response = await f.fetch.invoke(
      { documents: [{ documentId: "original", maxContentChars: 512, contentOffset: offset }] },
      { ...ctx, recallSnippets: new Map([["original", snippet]]) },
    );
    expect(response).toMatchObject({
      kind: "document.batch",
      items: [{ document: { content: text.slice(0, 512) } }],
    });
  }
});
