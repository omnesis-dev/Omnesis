// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { expect, it, vi } from "vitest";
import {
  serializeToolResultForModel,
  CitationReads,
  createAnnotateTool,
  summarizeToolArgs,
} from "@omnesis/agent";
import { createFetchManyTool } from "@omnesis/agent/src/tools/fetch-many.js";
import { toolResultSchema } from "@omnesis/core";
import { recallDocuments, recallTool, surveyPassage } from "./knowledge-recall.js";
import { combinedClues, words } from "./knowledge-recall-ranking.js";
import type { SearchPort, ToolContext, ToolHandle } from "@omnesis/agent";

const ctx: ToolContext = {
  sessionId: "turn",
  messageId: "msg",
  caller: { kind: "operator" },
  timeZone: "UTC",
};
const ref = (id: string, title: string, sourceId = "sample") => ({
  documentId: id,
  title,
  sourceId,
  sourceType: "sample",
});
const fixture = (query: (q: string) => ReturnType<typeof ref>[]): SearchPort => ({
  originalPreviews: (hits) => hits,
  search: vi.fn(async ({ query: q }) => ({ query: q, durationMs: 1, results: query(q) })),
});
const batch = () =>
  ({
    name: "fetch_many",
    schema: {} as never,
    description: "",
    invoke: vi.fn(async () => ({ kind: "document.batch" as const, items: [] })),
  }) satisfies ToolHandle;

it("keeps owner questions, source ids and search phrases out of tool progress logs", () => {
  const tool = recallTool(
    fixture(() => []),
    batch(),
    () => true,
  );
  const input = {
    question: "private-question",
    subjects: ["private-subject"],
    alreadyRead: ["private-id"],
  };
  for (const args of [input, { ...input, survey: true }, { ...input, limit: -1 }, null]) {
    expect(summarizeToolArgs(tool, args)).toBe("Find original records");
  }
});

it("bridges to a short corrective reply while excluding generated memories and other conversations", async () => {
  const port = fixture((q) =>
    q === "ACK-847"
      ? [ref("new", "ACK847"), ref("wrong", "ACK848")]
      : [
          ref("echo", "Meadow order FAKE864", "omnesis-chat"),
          ref("wiki", "Meadow order FAKE865", "brain-knowledge"),
          ref("loop", "Meadow order FAKE866", "open-loops"),
          ref("old", "Meadow order ACK-847"),
        ],
  );
  const fetch = batch();
  const tool = recallTool(port, fetch, () => true);
  const result = await tool.invoke({ question: "Meadow order #no-filter" }, ctx);
  expect(result.kind).toBe("document.batch");
  expect(port.search).toHaveBeenCalledTimes(2);
  expect(port.search).toHaveBeenLastCalledWith(
    expect.objectContaining({
      query: "ACK-847",
      currentConversationId: "turn",
      literal: true,
      originalsOnly: true,
      timeZone: "UTC",
    }),
    undefined,
  );
  expect(fetch.invoke).toHaveBeenCalledWith(
    {
      documents: [
        { documentId: "old", maxContentChars: 2048 },
        { documentId: "new", maxContentChars: 2048 },
      ],
    },
    expect.objectContaining({ ...ctx, recallSnippets: new Map() }),
  );
});

it("reserves a place for both sides of a comparison despite an uneven number of search hits", async () => {
  const port = fixture((q) =>
    q === "ribbon"
      ? [ref("b", "Ribbon")]
      : Array.from({ length: 16 }, (_, i) => ref("a" + i, "Knitting needles red price")),
  );
  const { ids } = await recallDocuments(
    port,
    {
      question: "Knitting needles red price and ribbon",
      subjects: ["needles", "ribbon"],
      limit: 2,
    },
    ctx,
  );
  expect(ids).toEqual(["a0", "b"]);
});

it("tries a plain name with its qualifier without surrendering either independent search", async () => {
  const question = "Which filter fits the indigo spectrometer?";
  const subjects = ["indigo spectrometer", "filter"];
  const joint = '"indigo spectrometer" "filter"';
  const port = fixture((query) => {
    if (query === joint)
      return [
        ref("weak", "The filter drawer"),
        ref("generated", "indigo spectrometer filter", "brain-knowledge"),
        ref("right", "indigo spectrometer filter specification"),
        ref("right", "indigo spectrometer filter specification"),
      ];
    return Array.from({ length: 16 }, (_, i) =>
      query === "filter"
        ? ref("mesh-" + i, "Spare filter")
        : ref("meter-" + i, "indigo spectrometer manual"),
    );
  });
  const input = { question, subjects, limit: 6 };
  const { ids, previews } = await recallDocuments(port, { ...input, includeLeads: true }, ctx);
  expect(ids.slice(0, 3)).toEqual(["meter-0", "mesh-0", "right"]);
  expect(new Set(ids).size).toBe(ids.length);
  expect([...ids, ...previews!.map((hit) => hit.documentId)]).not.toContain("weak");
  expect(ids).not.toContain("generated");
  expect(port.search).toHaveBeenCalledTimes(4);
  expect(port.search).toHaveBeenCalledWith(
    expect.objectContaining({
      query: joint,
      literal: false,
      originalsOnly: true,
      limit: 16,
      currentConversationId: "turn",
      timeZone: "UTC",
    }),
    expect.any(AbortSignal),
  );
  for (const extra of [
    {},
    { survey: true, includeLeads: true },
    { limit: 2, includeLeads: true },
    { alreadyRead: ["mesh-0"], includeLeads: true },
  ]) {
    vi.mocked(port.search).mockClear();
    const ordinary = await recallDocuments(port, { ...input, ...extra }, ctx);
    expect(port.search).toHaveBeenCalledTimes(3);
    expect(ordinary.ids).not.toContain("right");
  }
});

it("keeps optional matches out of code follow-ups and preserves the literal results on failure", async () => {
  const request = {
    question: "Which filter fits the indigo spectrometer?",
    subjects: ["indigo spectrometer", "filter"],
    limit: 4,
    includeLeads: true,
  };
  for (const fail of [false, true]) {
    const port = fixture((query) => {
      if (query === "MW661") throw new Error("unplanned lookup");
      if (query.startsWith('"')) {
        if (fail) throw new Error("busy");
        return [ref("joint", "indigo spectrometer filter MW661")];
      }
      return [ref("literal", "indigo spectrometer")];
    });
    const result = await recallDocuments(port, request, ctx);
    expect(result.ids).toContain("literal");
    expect(result.ids.includes("joint")).toBe(!fail);
    expect(port.search).toHaveBeenCalledTimes(4);
  }
});

it("bounds extra search time and ignores snapshots arriving after the deadline", async () => {
  const late = Promise.withResolvers<Awaited<ReturnType<SearchPort["search"]>>>();
  const port = fixture(() => [ref("base", "Ceramic register")]);
  let stopped: AbortSignal | undefined;
  const ordinary = port.search;
  port.search = (input, stop) => {
    if (input.literal) return ordinary(input, stop);
    stopped = stop;
    return late.promise;
  };
  port.originalSnapshot = (ids) => JSON.stringify(ids);
  const input = {
    question: "Which filter fits the indigo spectrometer?",
    subjects: ["indigo spectrometer", "filter"],
    includeLeads: true,
  };
  vi.useFakeTimers();
  try {
    const call = recallDocuments(port, input, ctx);
    await vi.advanceTimersByTimeAsync(151);
    const result = await call;
    expect(stopped?.aborted).toBe(true);
    expect(result.ids).toEqual(["base"]);
    const snapshot = JSON.stringify(result.captured);
    late.resolve({
      query: "joint",
      durationMs: 170,
      results: [ref("late", "indigo spectrometer filter")],
    });
    await late.promise;
    expect(JSON.stringify(result.captured)).toBe(snapshot);
    const cancel = new AbortController();
    const attempt = recallDocuments(port, input, { ...ctx, abortSignal: cancel.signal });
    cancel.abort();
    await expect(attempt).rejects.toMatchObject({ name: "AbortError" });
    expect(stopped?.aborted).toBe(true);
  } finally {
    vi.useRealTimers();
  }
});

it("keeps a translated page cue when one unrelated original matches the question", async () => {
  const port = fixture(() => [ref("image", "Ceramic display")]);
  port.originalSnapshot = (ids) => JSON.stringify(ids);
  const question = "What permission does the studio have?";
  const alias = "Accès au four";
  const related = vi.fn(async () => [
    { edge: "claim" as const, ref: ref("permit", "Kiln permit") },
  ]);
  const result = await recallDocuments(
    port,
    { question, subjects: [alias], includeLeads: true },
    ctx,
    () => true,
    related,
  );
  expect(related).toHaveBeenCalledWith(
    ["image"],
    expect.objectContaining({
      question,
      direct: expect.objectContaining({ leadQuery: expect.stringContaining(alias) }),
    }),
    expect.any(AbortSignal),
  );
  expect(result.ids).toEqual(["image"]);
  expect(result.previews?.map((r) => r.documentId)).toEqual(["permit"]);
});

it("quotes only contiguous original words, without adding identifiers or parsing filters", () => {
  const question = "Which filter fits the indigo spectrometer?";
  for (const pair of [
    ["indigo spectrometer", "source:box"],
    ["indigo spectrometer", 'filter"'],
    ["indigo spectrometer", "Indigo"],
    ["indigo spectrometer", "adapter"],
    ["indigo and spectrometer", "filter"],
    ["spectrometer indigo", "filter"],
    ["indigo spectrometer", "filter basket"],
  ])
    expect(combinedClues(question, pair)).toBeUndefined();
  expect(combinedClues(question + " ACK-847", ["indigo spectrometer", "filter"])).toBeUndefined();
  expect(
    combinedClues("Quel filtre pour le prisme ambré ?", ["Filtre", "Prisme ambré"])?.query,
  ).toBe('"Prisme ambré" "Filtre"');
});

it("fails closed for a non-owner, a missing audience, invalid input and a feature disabled during search", async () => {
  let enabled = true;
  const port = fixture(() => {
    enabled = false;
    return [ref("old", "Meadow order ACK-847")];
  });
  const fetch = batch();
  const tool = recallTool(port, fetch, () => enabled);
  const input = { question: "Meadow order" };
  for (const caller of [undefined, { kind: "integration" as const, slug: "foreign" }]) {
    expect(await tool.invoke(input, { ...ctx, caller })).toMatchObject({ kind: "error" });
  }
  for (const raw of [
    { ...input, limit: 9 },
    { ...input, subjects: ["a", "b", "c"] },
    { ...input, arbitraryIds: ["private"] },
  ]) {
    expect(await tool.invoke(raw, ctx)).toMatchObject({ kind: "error", code: "invalid_args" });
  }
  expect(port.search).not.toHaveBeenCalled();
  expect((await tool.invoke(input, ctx)).kind).toBe("error");
  expect(port.search).toHaveBeenCalledTimes(1);
  expect(fetch.invoke).not.toHaveBeenCalled();
});

it("keeps a failed search distinct from an empty one, and honors cancellation", async () => {
  const fetch = batch();
  const bad = recallTool(
    fixture(() => {
      throw Error("secret");
    }),
    fetch,
    () => true,
  );
  const input = { question: "not found" };
  const failure = await bad.invoke(input, ctx);
  expect(failure.kind).toBe("error");
  expect(JSON.stringify(failure)).not.toContain("secret");
  const empty = recallTool(
    fixture(() => []),
    fetch,
    () => true,
  );
  expect(await empty.invoke(input, ctx)).toEqual({ kind: "document.batch", items: [] });
  const controller = new AbortController();
  const slow = recallTool(
    fixture(() => {
      controller.abort();
      return [ref("new", "test")];
    }),
    fetch,
    () => true,
  );
  await expect(slow.invoke(input, { ...ctx, abortSignal: controller.signal })).rejects.toThrow();
  expect(fetch.invoke).not.toHaveBeenCalled();
});

it("preserves a lagging scan even when a second search and canonical read succeed", async () => {
  const coverage = {
    status: "catching_up",
    corpusBoundary: "2026-01-02",
    publishedThrough: "2026-01-01",
    notice: "A source is pending",
  } as const;
  const port: SearchPort = {
    async search({ query }) {
      const initial = query === "Meadow order";
      return {
        query,
        durationMs: 1,
        coverage: initial ? coverage : { ...coverage, status: "scanned" },
        results: [ref("a", "Meadow order ACK-847")],
      };
    },
  };
  const result = await recallTool(port, batch(), () => true).invoke(
    { question: "Meadow order" },
    ctx,
  );
  expect(result).toMatchObject({ kind: "document.batch", coverage });
});

it("withdraws the batch if the Lab feature is turned off during the read", async () => {
  let on = true;
  const published = vi.fn();
  const fetch = {
    ...batch(),
    async invoke(_input: unknown, run: ToolContext) {
      run.onChildStart?.({ index: 0, tool: "fetch_document" });
      run.onChildResult?.({
        index: 0,
        result: { kind: "error", code: "error", message: "private" },
      });
      run.deliverRecallRead?.(published);
      on = false;
      return { kind: "document.batch" as const, items: [] };
    },
  };
  const tool = recallTool(
    fixture(() => [ref("a", "Receipt")]),
    fetch,
    () => on,
  );
  expect(
    await tool.invoke(
      { question: "Receipt" },
      { ...ctx, onChildStart: published, onChildResult: published },
    ),
  ).toMatchObject({
    kind: "error",
    code: "recall_unavailable",
  });
  expect(published).not.toHaveBeenCalled();
});

it.each([1, 8])(
  "protects the leading unseen answer against a full set of reference matches (limit %s)",
  async (limit) => {
    const question = "Travel box ticket status";
    const port = fixture((q) =>
      q === "TM-509"
        ? [
            ref("record", "TM509"),
            ...Array.from({ length: limit }, (_, i) => ref("receipt" + i, "TM-509")),
          ]
        : [ref("decision", question), ref("record", "Travel box TM-509")],
    );
    const { ids } = await recallDocuments(
      port,
      { question, alreadyRead: ["record"], limit },
      ctx,
      undefined,
      undefined,
      undefined,
      () => true,
    );
    expect(ids).toHaveLength(limit);
    expect(ids).toContain("decision");
    expect(ids).not.toContain("record");
  },
);
it("uses a previously read document as a lead without spending another read on it", async () => {
  const port = fixture((q) =>
    q === "TM-509"
      ? [ref("record", "TM509"), ref("receipt", "TM-509")]
      : [ref("record", "Travel box TM-509")],
  );
  const fetch = batch();
  const reads = new CitationReads();
  port.originalRevision = () => "read";
  reads.record(
    ctx,
    {
      ref: ref("record", "Travel box"),
      document: { id: "record", content: "box" },
      readSnapshot: { documentId: "record", version: "v", sourceRevision: "read" },
    },
    true,
  );
  const tool = recallTool(port, fetch, () => true, undefined, Date.now, reads);
  expect(
    await tool.invoke({ question: "Travel box", alreadyRead: ["record"], limit: 1 }, ctx),
  ).toMatchObject({ kind: "document.batch" });
  expect(fetch.invoke).toHaveBeenCalledWith(
    { documents: [{ documentId: "receipt", maxContentChars: 2048 }] },
    expect.objectContaining(ctx),
  );
});

it("keeps an original until its current text reached this turn, including after a search-only preview", async () => {
  const first = ref("letter", "Cobalt linen deposit");
  const port = fixture(() => [first, ref("byline", "Linen request")]);
  let current = "r1";
  port.originalRevision = vi.fn(() => current);
  const reads = new CitationReads(),
    fetch = batch();
  const tool = recallTool(port, fetch, () => true, undefined, Date.now, reads);
  const expectNext = async (documentId: string, turn = ctx) => {
    const result = await tool.invoke(
      { question: "Cobalt linen deposit", limit: 1, alreadyRead: ["letter"] },
      turn,
    );
    expect(result.kind).toBe("document.batch");
    expect(fetch.invoke).toHaveBeenLastCalledWith(
      { documents: [{ documentId, maxContentChars: 2048 }] },
      expect.objectContaining({ messageId: turn.messageId }),
    );
  };
  await tool.invoke({ question: "Cobalt linen deposit", survey: true }, ctx);
  await expectNext("letter");
  expect(port.originalRevision).not.toHaveBeenCalled();
  let publish: (() => void) | undefined;
  const staged = {
    ...ctx,
    deliverDocumentRead: (_id: string, commit: () => void) => {
      publish = commit;
    },
  };
  reads.record(
    staged,
    {
      ref: first,
      document: { id: "letter", content: "Linen" },
      readSnapshot: { documentId: "letter", sourceRevision: "r1", version: "exact" },
    },
    false,
    { offset: 0, length: 5 },
  );
  await expectNext("letter");
  publish!();
  await expectNext("byline");
  await expectNext("letter", { ...ctx, messageId: "later" });
  current = "r2";
  await expectNext("letter");
  current = "r1";
  reads.forgetTurn(ctx);
  await expectNext("letter");
});

it("reserves a distinct witness for each subject even if a shared announcement leads both", async () => {
  const common = ref("general", "Timetable for south and north routes");
  const port = fixture((q) =>
    q === "south"
      ? [common, ref("south", "South")]
      : [common, ref("notice", "Timetable for north routes")],
  );
  const { ids } = await recallDocuments(
    port,
    { question: "Timetable for south and north routes", subjects: ["north", "south"], limit: 2 },
    ctx,
  );
  expect(ids).toEqual(["general", "south"]);
});

it("excludes a generated mirror even when only its exclusive document type survives", async () => {
  const port = fixture(() => [
    { ...ref("copy", "Bookings", "unknown"), documentType: "knowledge" },
    { ...ref("message", "Booking", "notes"), documentType: "conversation" },
  ]);
  expect((await recallDocuments(port, { question: "Booking" }, ctx)).ids).toEqual(["message"]);
});

it.each(["unique", "repeated", "whitespace"])(
  "opens a matching middle chunk using a distinctive live anchor (%s)",
  async (variant) => {
    const lead = "First section only.";
    const key = "Glaze thickness is limited to two coats.";
    const chunk =
      "Drying conditions. ".padEnd(1680, "a") + " Middle ".repeat(27) + key + ".".repeat(112);
    expect(chunk.length).toBe(2048);
    const prior =
      lead.padEnd(300, "-") +
      (variant === "repeated" ? chunk.slice(0, 1600) : "b".repeat(1600)) +
      "-".repeat(148);
    const live = variant === "whitespace" ? chunk.replace(" Middle ", "   Middle ") : chunk;
    const body = prior + live + "c".repeat(2048);
    const record = { ...ref("manual", "Tile notes"), snippet: chunk };
    const port = fixture(() => [record]);
    const reads = new CitationReads();
    const item = {
      ref: ref("manual", "Tile notes"),
      document: { id: "manual", content: body },
      readSnapshot: { documentId: "manual", version: "v" },
    };
    const fetch = createFetchManyTool({
      port: { fetch: () => Promise.resolve(item) },
      citationReads: reads,
    });
    const tool = recallTool(port, fetch, () => true, undefined, Date.now, reads);
    const result = await tool.invoke({ question: "What is the glaze thickness limit?" }, ctx);
    expect(result).toMatchObject({
      kind: "document.batch",
      items: [
        {
          document: {
            content: expect.stringContaining(key),
            contentRange: { offset: 2048, returnedCharacters: 2048, truncated: true },
          },
        },
      ],
    });
    expect(reads.resolve(ctx, item, key)).toEqual({ quote: key });
    expect(reads.resolve(ctx, item, lead)).toBeNull();
  },
);

it("centres the read on a more informative passage from a later lookup in the same document", async () => {
  const generic = "The quarterly manual covers many different areas.";
  const specific = "For a cobalt sail, use a double overlock on the hem.";
  const port = fixture((q) => [
    { ...ref("handbook", "Sailmaking manual"), snippet: q === "cobalt hem" ? specific : generic },
  ]);
  const result = await recallDocuments(
    port,
    { question: "What seam belongs in this manual?", subjects: ["cobalt hem"] },
    ctx,
  );
  expect(result.ids).toEqual(["handbook"]);
  expect(result.snippets.get("handbook")).toBe(specific);
});

it("follows sparse corrections from the best three hits, without giving authority to their links", async () => {
  const port = fixture(() =>
    Array.from({ length: 8 }, (_, i) => ref("hit" + i, i ? "receipt" : "Balloon fittings invoice")),
  );
  const related = vi.fn(async (ids: string[]) => [
    { from: ids[0]!, edge: "replies-to" as const, ref: ref("reply", "Accepted") },
    {
      from: ids[0]!,
      edge: "part-of-thread" as const,
      ref: ref("echo", "Author transcript", "omnesis-chat"),
    },
    { from: "unrelated", edge: "succeeds" as const, ref: ref("other", "Unrelated") },
  ]);
  const res = await recallDocuments(
    port,
    { question: "Balloon fittings invoice", limit: 3 },
    ctx,
    undefined,
    related,
  );
  expect(related).toHaveBeenCalledWith(
    ["hit0", "hit1", "hit2"],
    undefined,
    expect.any(AbortSignal),
  );
  expect(res.ids).toEqual(["hit0", "reply", "hit1"]);
  expect(res.snippets.has("reply")).toBe(false);
  await recallDocuments(port, { question: "Balloon fittings", limit: 1 }, ctx, undefined, related);
  expect(related).toHaveBeenCalledTimes(1);
});

it("continues without structural leads when the reader is unavailable or slow", async () => {
  const port = fixture(() => [ref("only", "Logbook")]);
  const invoke = async (related: () => Promise<never>) =>
    (await recallDocuments(port, { question: "Logbook" }, ctx, undefined, related)).ids;
  expect(
    await invoke(async () => {
      throw Error("stopped");
    }),
  ).toEqual(["only"]);
  vi.useFakeTimers();
  try {
    const call = invoke(() => new Promise<never>(() => {}));
    await vi.advanceTimersByTimeAsync(151);
    expect(await call).toEqual(["only"]);
  } finally {
    vi.useRealTimers();
  }
});

it.each([null, "v2"])(
  "drops every pending receipt and body when a record changes before delivery (%s)",
  async (after) => {
    const port = fixture(() => [ref("one", "Logbook"), ref("two", "Logbook")]);
    let version: string | null = "v1";
    port.originalSnapshot = () => version;
    const commit = vi.fn();
    const fetch = {
      ...batch(),
      async invoke(_input: unknown, run: ToolContext) {
        run.deliverRecallRead?.(commit);
        version = after;
        return { kind: "document.batch" as const, items: [] };
      },
    };
    const tool = recallTool(port, fetch, () => true);
    expect(await tool.invoke({ question: "Logbook" }, ctx)).toMatchObject({ kind: "error" });
    expect(commit).not.toHaveBeenCalled();
  },
);

it("preserves a high-ranked sparse hit and counts duplicate chunks only once per search", async () => {
  const heading = "Copper workshop south induction";
  const port = fixture((q) =>
    q === "south induction"
      ? [ref("lead", heading), ref("other", "Revised"), ref("bridge", "Changement")]
      : [
          ref("lead", heading),
          ref("other-strong", heading),
          ref("bridge", "Changement"),
          ref("noisy", "Various"),
          ref("noisy", "Various"),
          ref("noisy", "Various"),
          ref("extra", heading),
        ],
  );
  const { ids } = await recallDocuments(
    port,
    { question: heading, subjects: ["south induction"], limit: 3 },
    ctx,
  );
  expect(ids).toEqual(["lead", "other-strong", "bridge"]);
});

it("does not spend a code search on one generic matching term unless a reference is explicit", async () => {
  const port = fixture(() => [ref("noise", "Workshop AB-480")]);
  await recallDocuments(port, { question: "Workshop registration" }, ctx);
  expect(port.search).toHaveBeenCalledTimes(1);
  await recallDocuments(port, { question: "AB480" }, ctx);
  expect(port.search).toHaveBeenCalledTimes(3);
});

it("follows one word only when it is the entire title apart from its reference", async () => {
  const port = fixture((q) =>
    q === "Quickfern"
      ? [
          ref("booking", "Quickfern PV648"),
          ref("old", "Quickfern exhibit PV649"),
          { ...ref("unrelated", "Elsewhere PV650"), snippet: "Quickfern" },
        ]
      : [ref("change", q)],
  );
  const { ids } = await recallDocuments(port, { question: "Quickfern" }, ctx);
  expect(vi.mocked(port.search).mock.calls.map(([request]) => request.query)).toEqual([
    "Quickfern",
    "PV648",
  ]);
  expect(ids).toContain("change");
});

it("trades a weak tail hit only for the final member of a joint claim", async () => {
  const title = "Meadow stargazing schedule";
  const port = fixture(() => Array.from({ length: 7 }, (_, i) => ref("match" + i, title)));
  const read = async (joint?: string[][]) => {
    const { ids } = await recallDocuments(
      port,
      { question: title, subjects: ["Meadow stargazing"], limit: 6 },
      ctx,
      undefined,
      async () => [
        { from: "match0", edge: "co-support", ref: ref("peer", "Necessary condition"), joint },
      ],
    );
    expect(new Set(ids).size).toBe(6);
    return ids;
  };
  expect(await read()).not.toContain("peer");
  expect(await read([["match0", "unavailable", "peer"]])).not.toContain("peer");
  expect(await read([["match0", "match5", "peer"]])).toEqual([
    "match0",
    "match1",
    "match2",
    "match3",
    "peer",
    "match5",
  ]);
  expect(
    await read([
      ["match0", "match5"],
      ["match0", "peer"],
    ]),
  ).toEqual(["match0", "match1", "match2", "match3", "peer", "match5"]);
});

it("keeps an exact identifier chain ahead of a repeated weak hit for the final read", async () => {
  const heading = "Workshop registration";
  const port = fixture((q) =>
    q === "AB-480"
      ? [ref("receipt", "AB480")]
      : [
          ref("lead", heading + " AB-480"),
          ref("loose", "Space"),
          ref("strong", heading + " final notice deadline"),
        ],
  );
  const { ids } = await recallDocuments(
    port,
    { question: heading + " final notice deadline", subjects: ["workshop"], limit: 3 },
    ctx,
  );
  expect(ids).toEqual(["lead", "strong", "receipt"]);
});

it("keeps the two leading whole-question hits when many literal title matches compete for the tail", async () => {
  const q = "What became of the lantern show at the harbour?";
  const labels = ["lantern", "harbour"];
  const port = fixture((query) =>
    query === q
      ? [ref("decision", "Moved indoors"), ref("terms", "With a permit"), ref("noise", "Old note")]
      : Array.from({ length: 6 }, (_, i) => ref(query + i, "Harbour lantern show")),
  );
  const { ids } = await recallDocuments(port, { question: q, subjects: labels }, ctx);
  expect(ids).toHaveLength(6);
  expect(ids).toEqual(expect.arrayContaining(["decision", "terms", "lantern0", "harbour0"]));
  expect(new Set(ids).size).toBe(6);
});

it.each([false, true])(
  "an unproductive reference search never crowds out the main question (echo %s)",
  async (echo) => {
    const question = "What became of the lantern show at the harbour?";
    const port = fixture((q) => {
      if (q === question)
        return [
          ref("decision", "Moved indoors"),
          ref("terms", "With a permit"),
          ref("noise", "Old note"),
        ];
      if (q === "AB-480") return echo ? [ref("lantern4", "Harbour lantern show AB-480")] : [];
      return Array.from({ length: 6 }, (_, i) =>
        ref(q + i, "Harbour lantern show" + (i === 4 ? " AB-480" : "")),
      );
    });
    const result = await recallDocuments(port, { question, subjects: ["lantern", "harbour"] }, ctx);
    expect(port.search).toHaveBeenCalledTimes(4);
    expect(result.ids).toEqual(
      expect.arrayContaining(["decision", "terms", "lantern0", "harbour0"]),
    );
  },
);

it.each([1, 4])("offers a corrective reply ahead of page leads with %i reads", async (limit) => {
  const question = "Lantern hinge";
  const records = Array.from({ length: 15 }, (_, i) => ref("entry" + i, question));
  const correction = ref("change", "Revised part");
  const port = fixture(() => [...records, correction]);
  const result = await recallDocuments(
    port,
    { question, includeLeads: true, limit },
    ctx,
    undefined,
    async () => [
      ...Array.from({ length: 6 }, (_, i) => ({
        edge: "claim" as const,
        ref: ref("page" + i, "Hinge drawing"),
      })),
      { edge: "replies-to", from: limit === 1 ? "entry0" : "entry2", ref: correction },
    ],
  );
  expect(result.ids[0]).toBe("entry0");
  expect(result.ids.length).toBe(limit);
  expect(result.previews?.[0]?.documentId).toBe("change");
  expect(result.previews?.[1]?.documentId).toBe("page0");
});

it.each(["co-support", "part-of-thread"] as const)(
  "requests a fresh preview for an untitled %s link alongside a crowded search",
  async (edge) => {
    const question = "Ceramic molds";
    const port = fixture(() => Array.from({ length: 16 }, (_, i) => ref("entry" + i, question)));
    let opening: ReadonlySet<string> | undefined;
    port.originalPreviews = (hits, include) => {
      opening = include;
      return hits.map((hit) =>
        include?.has(hit.documentId) ? { ...hit, snippet: "Amended conditions" } : hit,
      );
    };
    const result = await recallDocuments(
      port,
      { question, includeLeads: true, limit: 8 },
      ctx,
      undefined,
      () =>
        Promise.resolve([
          {
            edge,
            from: "entry0",
            ref: ref("peer", ""),
            ...(edge === "co-support" ? { joint: [["entry0", "peer"]] } : {}),
          },
        ]),
    );
    expect(result.ids).toContain("entry0");
    expect(result.ids).not.toContain("peer");
    expect(result.previews).toContainEqual(
      expect.objectContaining({ documentId: "peer", snippet: "Amended conditions" }),
    );
    expect(opening?.has("peer")).toBe(true);
  },
);
it("includes a terse linked correction alongside a full batch of alternatives", async () => {
  const title = "Cedar workshop loading";
  const port = fixture((q) =>
    q === "WF204"
      ? [ref("change", "WF204")]
      : Array.from({ length: 16 }, (_, i) =>
          ref("entry" + i, i === 5 ? title + " WF204" : i < 8 ? title : "Cedar"),
        ),
  );
  const result = await recallDocuments(
    port,
    { question: title, includeLeads: true, limit: 8 },
    ctx,
  );
  expect(result.ids).toHaveLength(8);
  expect(port.search).toHaveBeenCalledTimes(2);
  expect(result.ids).toContain("entry5");
  expect(result.ids).not.toContain("change");
  expect(result.previews?.map((r) => r.documentId)).toContain("change");
  expect(result.previews?.length).toBeLessThanOrEqual(8);
});

it("limits weak follow-up reads but can still reach the first new item after four seen results", async () => {
  const question = "Rope and canvas";
  const port = fixture(() =>
    ["a", "b", "c", "d", "e", "f"].map((id) => ref(id, "Rope and canvas")),
  );
  const follow = (alreadyRead: string[]) =>
    recallDocuments(
      port,
      { question, alreadyRead, limit: 2 },
      ctx,
      undefined,
      undefined,
      undefined,
      () => true,
    );
  expect((await follow(["a", "b", "c"])).ids).toEqual(["d"]);
  expect((await follow(["a", "b", "c", "d"])).ids).toEqual(["e"]);
  expect((await follow(["a", "b", "c", "d", "e", "f"])).ids).toEqual([]);
});

const issueDate = Date.parse("2021-02-11T10:00:00Z");
const thirtyDays = 30 * 86_400_000;

async function datedTail(
  changeAt: number | undefined,
  opts: {
    heldAt?: number;
    question?: string;
    title?: string;
    joint?: boolean;
    archive?: boolean;
    weak?: boolean;
    now?: number;
  } = {},
) {
  const title = "Cedar workshop loading notes";
  const rows = Array.from({ length: 6 }, (_, i) => ({
    ...ref("note" + i, title),
    ts: i === 5 && "heldAt" in opts ? opts.heldAt : issueDate,
  }));
  const change = { ...ref("change", opts.title ?? "Notice"), ts: changeAt };
  const port = fixture((q) => (opts.weak && q === "loading" ? rows : [...rows, change]));
  const result = await recallDocuments(
    port,
    { question: opts.question ?? title, subjects: ["Cedar workshop", "loading"] },
    ctx,
    undefined,
    opts.joint
      ? async () => [
          {
            from: "note0",
            edge: "co-support" as const,
            ref: rows[5]!,
            joint: [["note0", "note5"]],
          },
        ]
      : opts.archive
        ? () =>
            Promise.resolve([
              { from: "note0", edge: "part-of-thread", ref: ref("archive", "Archive AB-480") },
            ])
        : undefined,
    opts.now,
  );
  expect(result.ids.slice(0, 5)).toEqual(["note0", "note1", "note2", "note3", "note4"]);
  expect(result.ids).toHaveLength(6);
  return result.ids[5];
}

it("applies event labels to near ties and keeps an unrelated graph identifier local", async () => {
  const question = "Cedar workshop loading in February?";
  const arrival = issueDate + thirtyDays;
  expect(await datedTail(arrival, { question, title: "March loading notice" })).toBe("note5");
  expect(await datedTail(arrival, { question, title: "Février loading notice" })).toBe("change");
  expect(await datedTail(arrival, { question, title: "New loading notice" })).toBe("change");
  expect(
    await datedTail(arrival, {
      question: "Cedar workshop loading for Thursday",
      title: "Monday loading notice",
    }),
  ).toBe("note5");
  expect(await datedTail(arrival, { archive: true })).toBe("change");
});
it("offers a comparably ranked later original in the last slot but leaves a weaker one out", async () => {
  expect(await datedTail(issueDate + thirtyDays)).toBe("change");
  expect(await datedTail(issueDate + thirtyDays, { now: issueDate })).toBe("note5");
  expect(await datedTail(issueDate + thirtyDays, { weak: true })).toBe("note5");
});

it.each(["on February 11", "on 11 February", "last Tuesday", "am 11. Februar", "3月18日"])(
  "keeps the historical tie when three searches name a date %s",
  async (when) => {
    const question = "Cedar workshop loading " + when + "?";
    expect(await datedTail(issueDate + thirtyDays, { question })).toBe("note5");
  },
);

it("protects a dated question, a distinct reference and a jointly required original", async () => {
  const later = issueDate + thirtyDays;
  expect(await datedTail(later, { question: "Cedar workshop loading on 2021-02-11?" })).toBe(
    "note5",
  );
  expect(await datedTail(later, { question: "Cedar workshop loading as of February?" })).toBe(
    "note5",
  );
  expect(await datedTail(later, { title: "Notice PV-716" })).toBe("note5");
  expect(
    await datedTail(later, { question: "Cedar workshop PV-715", title: "Notice PV-716" }),
  ).toBe("note5");
  expect(await datedTail(later, { joint: true })).toBe("note5");
});

it("needs a meaningful gap between two valid source timestamps", async () => {
  for (const ts of [
    undefined,
    NaN,
    Infinity,
    Number.MAX_SAFE_INTEGER,
    issueDate - thirtyDays,
    issueDate + thirtyDays - 1,
  ])
    expect(await datedTail(ts)).toBe("note5");
  for (const heldAt of [undefined, NaN, -Infinity, 0])
    expect(await datedTail(issueDate + thirtyDays, { heldAt })).toBe("note5");
});

it("offers a bounded shortlist of distinct originals without giving search hits read receipts", async () => {
  const badCut = "k".repeat(95) + "🪁";
  const notice = "n".repeat(180) + "2025-12-12T10:20:00Z";
  const port = fixture((q) => [
    ref("wiki", "Index", "brain-knowledge"),
    ref("log", "First discussion", "omnesis-chat"),
    { ...ref("shared", badCut), snippet: notice, extra: "internal notes" },
    ...Array.from({ length: 13 }, (_, i) => ({ ...ref(q + "-" + i, badCut), snippet: notice })),
  ]);
  const fetch = batch();
  const onRead = vi.fn();
  port.originalRevision = () => "live";
  const tool = recallTool(port, fetch, () => true, undefined, Date.now, {
    deliveredSourceRevision: (_ctx, id) => (id === "outside-0" ? "live" : undefined),
    requireSurveyReads: () => true,
  });
  const result = await tool.invoke(
    {
      question: "amendment",
      subjects: ["outside", "inside"],
      alreadyRead: ["outside-0"],
      survey: true,
    },
    { ...ctx, deliverRecallRead: onRead },
  );
  if (result.kind !== "search.results") throw Error("missing hits");
  expect(result.results.length).toBe(24);
  expect(JSON.stringify(result.results).length).toBeLessThanOrEqual(12000);
  expect(new Set(result.results.map((r) => r.documentId)).size).toBe(24);
  const ids = result.results.map((r) => r.documentId);
  for (const id of ["wiki", "log", "outside-0"]) expect(ids).not.toContain(id);
  expect(result.results.find((r) => r.documentId === "shared")).toEqual({
    ...ref("shared", "k".repeat(95)),
    snippet: "n".repeat(180),
  });
  expect(onRead).not.toHaveBeenCalled();
  expect(fetch.invoke).not.toHaveBeenCalled();
});

const mixedRequest = { question: "Pattern sheets", limit: 2, includeLeads: true };
function mixedRecall(duringRead?: () => void) {
  const records = Array.from({ length: 13 }, (_, i) => ({
    ...ref("sheet-" + i, "Pattern sheets"),
    snippet: "Stencil " + i + " uses a wide margin.",
  }));
  const port = fixture(() => [
    ref("generated", "Pattern sheets", "brain-knowledge"),
    ...records,
    records[0]!,
  ]);
  port.originalSnapshot = (ids) => JSON.stringify(ids);
  port.originalRevision = () => "current";
  const reads = new CitationReads();
  const documents = {
    async fetch(documentId: string) {
      const item = records.find((r) => r.documentId === documentId);
      if (!item) return null;
      await Promise.resolve();
      duringRead?.();
      return {
        ref: item,
        document: { id: documentId, content: item.snippet },
        readSnapshot: { documentId, version: "v", sourceRevision: "current" },
      };
    },
  };
  const fetch = createFetchManyTool({ port: documents, citationReads: reads });
  const annotate = createAnnotateTool({
    port: documents,
    citationReads: reads,
    checkOwnerQuotes: () => true,
  });
  const tool = recallTool(port, fetch, () => true, undefined, Date.now, reads);
  return { port, reads, fetch, annotate, tool };
}

it.each(["document", "leads", "survey"] as const)(
  "checks %s again after an unrelated tool finishes, before releasing a result or receipt",
  async (mode) => {
    for (const change of ["none", "revision", "disabled", "exception", "cancel"] as const) {
      const { port, reads, fetch } = mixedRecall();
      let enabled = true;
      const tool = recallTool(port, fetch, () => enabled, undefined, Date.now, reads);
      const publication: NonNullable<ToolContext["citationPublication"]> = {};
      const controller = new AbortController();
      const received = vi.fn();
      const result = await tool.invoke(
        {
          question: mixedRequest.question,
          limit: 2,
          ...(mode === "survey"
            ? { survey: true }
            : mode === "leads"
              ? { includeLeads: true }
              : {}),
        },
        {
          ...ctx,
          abortSignal: controller.signal,
          citationPublication: publication,
          deliverDocumentRead: received,
        },
      );
      expect(result.kind).toBe(mode === "survey" ? "search.results" : "document.batch");
      expect(received).not.toHaveBeenCalled();
      expect(publication.check).toBeTypeOf("function");
      if (change === "revision") port.originalSnapshot = () => "new";
      if (change === "disabled") enabled = false;
      if (change === "exception")
        port.originalSnapshot = () => {
          throw Error("private failure");
        };
      if (change === "cancel") controller.abort();
      const outgoing = publication.check!() ?? result;
      if (change === "none") {
        expect(outgoing).toBe(result);
        expect(received).toHaveBeenCalledTimes(mode === "survey" ? 0 : 2);
      } else {
        expect(outgoing).toEqual({
          kind: "error",
          code: "recall_unavailable",
          message: "Owner recall unavailable.",
        });
        expect(received).not.toHaveBeenCalled();
      }
      expect(reads.snapshot(ctx)).toEqual([]);
    }
  },
);

it("adds at most eight distinct live alternatives without changing the reads or searching again", async () => {
  const { port, tool, reads } = mixedRecall();
  const direct = await tool.invoke(
    { ...mixedRequest, includeLeads: false },
    { ...ctx, messageId: "direct" },
  );
  const hydrate = vi.fn<NonNullable<SearchPort["originalPreviews"]>>((hits) =>
    hits.map((r) => ({ ...r, title: "Current sheet", url: "https://example.org/hidden" })),
  );
  port.originalPreviews = hydrate;
  const result = await tool.invoke(mixedRequest, ctx);
  if (result.kind !== "document.batch" || !result.unopened) throw Error("missing alternatives");
  const { unopened, ...opened } = result;
  expect(opened).toEqual(direct);
  expect(port.search).toHaveBeenCalledTimes(2);
  expect(hydrate).toHaveBeenCalledTimes(1);
  expect(hydrate.mock.calls[0]![0]).toHaveLength(8);
  expect(unopened.map((hit) => hit.documentId)).toEqual(
    Array.from({ length: 8 }, (_, i) => "sheet-" + (i + 2)),
  );
  expect(unopened.every((hit) => hit.title === "Current sheet" && !("url" in hit))).toBe(true);
  expect(
    reads
      .snapshot(ctx)
      .map((r) => r.documentId)
      .sort(),
  ).toEqual(["sheet-0", "sheet-1"]);
  expect(toolResultSchema.parse(result)).toMatchObject({ unopened });
  expect(
    toolResultSchema.safeParse({ ...result, unopened: [...unopened, unopened[0]] }).success,
  ).toBe(false);
  const next = await tool.invoke(
    { ...mixedRequest, alreadyRead: ["sheet-0", "sheet-1", "sheet-2"] },
    ctx,
  );
  expect(next).toMatchObject({
    kind: "document.batch",
    items: [{ ref: { documentId: "sheet-2" } }, { ref: { documentId: "sheet-3" } }],
  });
  if (next.kind !== "document.batch") throw Error("missing reads");
  expect(next.unopened?.map((hit) => hit.documentId)).toEqual(
    Array.from({ length: 8 }, (_, i) => "sheet-" + (i + 4)),
  );
});

it("withholds citations for an unopened hit until delivery, even for an exact copy of the preview", async () => {
  const { tool, fetch, annotate } = mixedRecall();
  const result = await tool.invoke(mixedRequest, ctx);
  if (result.kind !== "document.batch" || !result.unopened?.[0]) throw Error("missing hit");
  const { documentId, snippet: quote } = result.unopened[0];
  const refusal = { kind: "error", code: "citation_read_required" };
  expect(await annotate.invoke({ documentId, quote }, ctx)).toMatchObject(refusal);
  expect(await annotate.invoke({ documentId, note: "A margin." }, ctx)).toMatchObject(refusal);
  let publish: (() => void) | undefined;
  await fetch.invoke(
    { documents: [{ documentId }] },
    {
      ...ctx,
      deliverDocumentRead: (_id, commit) => {
        publish = commit;
      },
    },
  );
  expect(await annotate.invoke({ documentId, quote }, ctx)).toMatchObject(refusal);
  publish!();
  expect(await annotate.invoke({ documentId, quote }, ctx)).toMatchObject({
    kind: "annotate.recorded",
    documentId,
    quote,
  });
});

it("keeps survey mode preview-only even if direct alternatives were requested", async () => {
  const { tool, reads } = mixedRecall();
  const result = await tool.invoke({ ...mixedRequest, survey: true }, ctx);
  if (result.kind !== "search.results") throw Error("missing survey");
  expect(result.results).toHaveLength(13);
  expect(result).not.toHaveProperty("unopened");
  expect(reads.snapshot(ctx)).toEqual([]);
  expect(result.results.every((hit) => reads.requiresRead(ctx, hit.documentId))).toBe(true);
});

it("applies the serialized preview budget after live hydration and fences exactly the hits shown", async () => {
  const { port, tool, reads } = mixedRecall();
  port.originalPreviews = (hits) =>
    hits.map((ref) => ({ ...ref, title: '"'.repeat(96), snippet: '"'.repeat(192) }));
  const result = await tool.invoke(mixedRequest, ctx);
  if (result.kind !== "document.batch" || !result.unopened) throw Error("missing alternatives");
  expect(JSON.stringify(result.unopened).length).toBeLessThanOrEqual(4000);
  expect(result.unopened.length).toBeLessThan(8);
  expect(toolResultSchema.safeParse(result).success).toBe(true);
  expect(
    toolResultSchema.safeParse({
      ...result,
      unopened: [{ ...result.unopened[0], title: "x".repeat(4000) }],
    }).success,
  ).toBe(false);
  const exposed = new Set(result.unopened.map((r) => r.documentId));
  for (let i = 2; i < 10; i++)
    expect(reads.requiresRead(ctx, "sheet-" + i)).toBe(exposed.has("sheet-" + i));
});

it("stores and fences only the mixed hits that fit after time annotations", async () => {
  const { port, tool, reads } = mixedRecall();
  port.originalPreviews = (hits) =>
    hits.map((ref) => ({ ...ref, snippet: "2026-06-05T17:28:00Z ".repeat(9) }));
  const result = await tool.invoke(mixedRequest, ctx);
  if (result.kind !== "document.batch" || !result.unopened) throw Error("missing alternatives");
  const projected = JSON.parse(serializeToolResultForModel(result, ctx)) as {
    unopened: { documentId: string }[];
  };
  const visible = projected.unopened.map((hit) => hit.documentId);
  expect(visible.length).toBeGreaterThan(0);
  expect(visible.length).toBeLessThan(8);
  expect(result.unopened.map((r) => r.documentId)).toEqual(visible);
  for (let i = 2; i < 10; i++)
    expect(reads.requiresRead(ctx, "sheet-" + i)).toBe(visible.includes("sheet-" + i));
});

it("reserves precisely the reads and partial set of alternatives that fit the host", async () => {
  const before = await mixedRecall().tool.invoke(mixedRequest, ctx);
  if (before.kind !== "document.batch" || !before.unopened?.length)
    throw Error("missing alternatives");
  const maxCharacters = serializeToolResultForModel(before, ctx).length - 1;
  const { tool, reads } = mixedRecall();
  const result = await tool.invoke(mixedRequest, {
    ...ctx,
    structuredReadDelivery: { maxCharacters, stage: vi.fn() },
  });
  expect(result.kind).toEqual("document.batch");
  expect(
    reads
      .snapshot(ctx)
      .map((r) => r.documentId)
      .sort(),
  ).toEqual(["sheet-0", "sheet-1"]);
  for (const [index, hit] of before.unopened.entries()) {
    expect(reads.requiresRead(ctx, hit.documentId)).toBe(index < before.unopened.length - 1);
  }
  expect(reads.requiresRead(ctx, "sheet-0")).toBe(true);
});

it.each(["change", "delete", "capacity", "abort"])(
  "withdraws the whole mixed response on a concurrent %s and publishes no staged reads",
  async (reason) => {
    const controller = new AbortController();
    const commit = vi.fn();
    let changed = false;
    const { port, tool, reads } = mixedRecall(() => {
      changed = true;
      if (reason === "abort") controller.abort();
    });
    port.originalSnapshot = (ids) => {
      if (changed && ids.includes("sheet-2")) {
        if (reason === "delete") return null;
        if (reason === "change") return "new";
      }
      return "current";
    };
    if (reason === "capacity")
      expect(
        reads.requireSurveyReads(
          ctx,
          Array.from({ length: 250 }, (_, i) => String(i)),
        ),
      ).toBe(true);
    const result = tool.invoke(mixedRequest, {
      ...ctx,
      abortSignal: controller.signal,
      deliverDocumentRead: commit,
    });
    if (reason === "abort") await expect(result).rejects.toThrow();
    else
      expect(await result).toEqual({
        kind: "error",
        code: "recall_unavailable",
        message: "Owner recall unavailable.",
      });
    expect(changed).toBe(true);
    expect(reads.snapshot(ctx)).toEqual([]);
    for (const id of ["sheet-0", "sheet-1", "sheet-2"])
      expect(reads.requiresRead(ctx, id)).toBe(false);
    if (reason === "capacity") {
      expect(
        reads.requireSurveyReads(
          ctx,
          Array.from({ length: 6 }, (_, i) => "new-" + i),
        ),
      ).toBe(true);
      expect(reads.requiresRead(ctx, "0")).toBe(true);
      expect(reads.requireSurveyReads(ctx, ["extra"])).toBe(false);
    }
    expect(commit).not.toHaveBeenCalled();
  },
);

it("never sends a mixed result from an unauthorized audience or an unavailable preview snapshot", async () => {
  const { tool, port, reads } = mixedRecall();
  const blocked = { kind: "error", code: "recall_unavailable" };
  expect(
    await tool.invoke(mixedRequest, { ...ctx, caller: { kind: "integration", slug: "test" } }),
  ).toMatchObject(blocked);
  expect(port.search).not.toHaveBeenCalled();
  for (const sourceId of ["other", "brain-knowledge"]) {
    port.originalPreviews = (hits) => hits.map((hit) => ({ ...hit, sourceId }));
    expect(await tool.invoke(mixedRequest, ctx)).toMatchObject(blocked);
  }
  port.originalPreviews = (hits) => hits;
  delete port.originalSnapshot;
  expect(await tool.invoke(mixedRequest, ctx)).toMatchObject(blocked);
  expect(reads.snapshot(ctx)).toEqual([]);
});

it.each([null, "r2"])(
  "withdraws the entire survey when an original changes during a lookup (%s)",
  async (after) => {
    const port = fixture(() => [ref("alpha", "River notebook")]);
    let revision: string | null = "r1";
    port.originalSnapshot = () => revision;
    const fetch = batch();
    const tool = recallTool(
      port,
      fetch,
      () => true,
      async () => {
        revision = after;
        return [];
      },
      Date.now,
      new CitationReads(),
    );
    const output = await tool.invoke({ question: "River", survey: true }, ctx);
    expect(output).toMatchObject({ kind: "error", code: "recall_unavailable" });
    expect(JSON.stringify(output)).not.toContain("notebook");
    expect(fetch.invoke).not.toHaveBeenCalled();
  },
);

it("finds a relevant later paragraph without promoting cached search text to evidence", () => {
  const greeting = "A long greeting about the previous exhibition. ".repeat(9);
  const decision = "The revised stencil fee is £28, including both plates.";
  const body = greeting + "\n\n" + decision;
  const focus = new Set(["stencil", "fee", "plates"]);
  for (const hint of [greeting, "Old fee from a different version", undefined]) {
    const passage = surveyPassage(body, hint, true, focus);
    expect(passage).toContain(decision);
    expect(body).toContain(passage);
    expect(passage!.length).toBeLessThanOrEqual(192);
  }
  expect(surveyPassage(body, undefined, false, focus)).toBeUndefined();
  expect(surveyPassage(null, greeting, true, focus)).toBeUndefined();
});

it.each(["October", "octobre", "oktober"])("finds a month in an unopened lead for %s", (month) => {
  const body = "September fee £40".padEnd(220, " ") + "\nOctober fee £28";
  const preview = surveyPassage(body, undefined, true, new Set(words(month + " fee")));
  expect(preview).toBe("October fee £28");
});
it("keeps distinct terms, number context and whole instants in a short verbatim preview", () => {
  const instruction = "Record the service window.\n\n";
  const banner = "Open open open open open. ".repeat(24);
  const slot =
    "Only our north ferry is open. Boarding at 2026-08-22T11:37:00Z. There is a £4 levy.";
  const body = instruction + banner + "\n\n" + slot + " 🏄".repeat(200);
  const passage = surveyPassage(body, banner, false, new Set(["ferry", "open", "north"]));
  expect(passage).toContain(slot);
  expect(body).toContain(passage);
  expect(passage).not.toMatch(/[\\uD800-\\uDBFF]$/u);
  const first = "Fare, £9 at 08:30.\n";
  expect(surveyPassage(first + banner, first, true, new Set(["fare"]))).toContain(first);
});

it("returns no preview without space to require a later read", async () => {
  const port = fixture(() => [ref("extra", "Candidate")]);
  const reads = new CitationReads();
  expect(
    reads.requireSurveyReads(
      ctx,
      Array.from({ length: 256 }, (_, i) => String(i)),
    ),
  ).toBe(true);
  for (const log of [undefined, reads]) {
    const tool = recallTool(port, batch(), () => true, undefined, Date.now, log);
    const result = await tool.invoke({ question: "preview", survey: true }, ctx);
    expect(result).toMatchObject({ kind: "error", code: "recall_unavailable" });
    expect(JSON.stringify(result)).not.toContain("Candidate");
  }
});

it("uses a shared rare phrase for survey ranking without changing automatic reads or searching for it", async () => {
  function experiment(leading: string) {
    const port = fixture((q) =>
      Array.from({ length: 16 }, (_, i) => ({
        ...ref(q + i, "Sorting room"),
        snippet:
          i === 0
            ? q + " " + leading
            : i === 15 && q === "collection"
              ? "Cambio al patio. Trestle weatherproof sleeve."
              : "No change in material.",
      })),
    );
    const request = { question: "delivery", subjects: ["collection"], limit: 3 };
    return { port, request };
  }
  const base = experiment("routine");
  const control = await recallDocuments(base.port, { ...base.request, survey: true }, ctx);
  const { port, request } = experiment("Trestle weatherproof sleeve.");
  const actual = await recallDocuments(port, { ...request, survey: true }, ctx);
  expect(actual.previews).toHaveLength(24);
  expect(actual.ids).toEqual(control.ids);
  expect(actual.ids).not.toContain("collection15");
  expect(control.previews?.map((r) => r.documentId)).not.toContain("collection15");
  expect(actual.previews?.map((r) => r.documentId)).toContain("collection15");
  expect(port.search).toHaveBeenCalledTimes(2);
  expect(vi.mocked(port.search).mock.calls.map(([input]) => input.query)).toEqual([
    "delivery",
    "collection",
  ]);
});

it("hydrates only the survey shortlist, then applies the exposure budget to current data", async () => {
  const port = fixture((q) => Array.from({ length: 16 }, (_, i) => ref(q + i, "Outdated")));
  const hydrate = vi.fn<NonNullable<SearchPort["originalPreviews"]>>((hits) =>
    hits.map((h) => ({
      ...h,
      title: "A".repeat(256),
      snippet: '"'.repeat(400),
      url: "https://example.org/excluded",
    })),
  );
  port.originalPreviews = hydrate;
  const reads = new CitationReads();
  const tool = recallTool(port, batch(), () => true, undefined, Date.now, reads);
  const request = { question: "races", subjects: ["harbour"] };
  await tool.invoke(request, ctx);
  expect(hydrate).not.toHaveBeenCalled();
  const result = await tool.invoke({ ...request, survey: true }, ctx);
  if (result.kind !== "search.results") throw Error("missing survey");
  expect(hydrate).toHaveBeenCalledTimes(1);
  expect(hydrate.mock.calls[0]![0]).toHaveLength(24);
  expect(result.results[0]).toMatchObject({ title: "A".repeat(96), snippet: '"'.repeat(192) });
  expect(result.results.length).toBeLessThan(24);
  const shown = new Set(result.results.map((hit) => hit.documentId));
  for (const { documentId } of hydrate.mock.calls[0]![0])
    expect(reads.requiresRead(ctx, documentId)).toBe(shown.has(documentId));
  expect(JSON.stringify(result.results).length).toBeLessThanOrEqual(12000);
  expect(JSON.stringify(result.results)).not.toMatch(/Outdated|excluded/);
});

it("never falls back to cached previews when the live batch is missing, partial or mismatched", async () => {
  const port = fixture(() => [ref("first", "Cached title"), ref("second", "Cached title")]);
  const tool = recallTool(port, batch(), () => true, undefined, Date.now, new CitationReads());
  for (const read of [
    undefined,
    () => null,
    () => [],
    () => [ref("first", "X"), ref("third", "Y")],
  ]) {
    port.originalPreviews = read;
    const result = await tool.invoke({ question: "harbour", survey: true }, ctx);
    expect(result).toMatchObject({ kind: "error", code: "recall_unavailable" });
    expect(JSON.stringify(result)).not.toContain("Cached");
  }
});

it("puts optional wiki leads in a survey even on a keyword miss, without granting a document read", async () => {
  const port = fixture(() => []);
  const fetch = batch();
  const link = vi.fn(async () => [
    { edge: "claim" as const, ref: ref("order", "Stage delivery") },
    { edge: "claim" as const, ref: ref("copy", "Generated", "brain-knowledge") },
  ]);
  const tool = recallTool(
    port,
    fetch,
    () => true,
    link,
    () => 123,
    new CitationReads(),
  );
  const question = "quiet rehearsal";
  const result = await tool.invoke({ question, survey: true }, ctx);
  expect(link).toHaveBeenCalledWith([], { question, at: 123 }, expect.any(AbortSignal));
  expect(result).toMatchObject({ kind: "search.results", results: [{ documentId: "order" }] });
  expect(fetch.invoke).not.toHaveBeenCalled();
  await tool.invoke({ question }, ctx);
  expect(link).toHaveBeenCalledTimes(1);
  expect(fetch.invoke).not.toHaveBeenCalled();
});

it.each([1, 2, 6])("keeps page-only leads unopened even with %i available reads", async (limit) => {
  const port = fixture(() => []);
  const fetch = batch();
  const reads = new CitationReads();
  const link = vi.fn(async () => [
    { edge: "claim" as const, ref: ref("order", "Stage delivery") },
    { edge: "claim" as const, ref: ref("copy", "Generated", "brain-knowledge") },
  ]);
  let revision = "v1";
  port.originalSnapshot = () => revision;
  const tool = recallTool(
    port,
    fetch,
    () => true,
    link,
    () => 123,
    reads,
  );
  const publication: NonNullable<ToolContext["citationPublication"]> = {};
  const result = await tool.invoke(
    { question: "quiet rehearsal", limit, includeLeads: true },
    { ...ctx, citationPublication: publication },
  );
  expect(result).toMatchObject({
    kind: "document.batch",
    items: [],
    unopened: [{ documentId: "order" }],
  });
  expect(fetch.invoke).not.toHaveBeenCalled();
  expect(reads.requiresRead(ctx, "order")).toBe(true);
  expect(reads.requiresRead(ctx, "copy")).toBe(false);
  expect(reads.deliveredSourceRevision(ctx, "order")).toBeFalsy();
  revision = "v2";
  expect(publication.check?.()).toMatchObject({ kind: "error", code: "recall_unavailable" });
});

it("keeps the keyword read and offers page-only leads on direct reads and retries", async () => {
  const port = fixture(() => [ref("desk", "Stage desk")]);
  port.originalSnapshot = (ids) => JSON.stringify(ids);
  const link = vi.fn(async () => [
    { edge: "claim" as const, ref: ref("order", "Stage delivery") },
    { edge: "claim" as const, ref: ref("desk", "Stage desk") },
    { edge: "claim" as const, ref: ref("prior", "Stage note") },
  ]);
  for (const limit of [1, 2, 6]) {
    const request = { question: "stage desk", includeLeads: true, limit };
    const { ids, previews } = await recallDocuments(port, request, ctx, () => true, link, 123);
    expect(ids).toEqual(["desk"]);
    expect(previews?.map((hit) => hit.documentId)).toEqual(["order", "prior"]);
    if (limit === 6)
      expect(link).toHaveBeenLastCalledWith(
        ["desk"],
        expect.objectContaining({
          direct: expect.objectContaining({ leadQuery: request.question }),
        }),
        expect.any(AbortSignal),
      );
    const retry = await recallDocuments(
      port,
      { ...request, alreadyRead: ["prior"] },
      ctx,
      () => true,
      link,
      123,
      () => true,
    );
    expect(retry.ids).toEqual(["desk"]);
    expect(retry.previews?.map((hit) => hit.documentId)).toEqual(["order"]);
  }
});

// A current document can share a weak query term with many older hits.
// Only one of those hits also names the same subject as the new document.
async function connectionPicks(
  extra: {
    request?: string;
    changed?: number;
    text?: string;
    shared?: boolean;
    anchor?: string;
    subjects?: string[];
    joint?: boolean;
    title?: string;
  } = {},
) {
  const now = Date.parse("2026-05-22T13:00:00Z");
  const day = 86_400_000;
  const common = "Glasshouse lighting delivery";
  const hits = Array.from({ length: 6 }, (_, i) => ({
    ...ref("s" + i, common),
    ts: i < 3 ? now - day : now - (60 + i) * day,
    snippet:
      i === 0 || extra.shared
        ? (extra.anchor ??
          "The fittings are for the silver alcove beside the moss basin. Copy " + i)
        : "Old inventory for room " + i,
  }));
  const change = {
    ...ref("new", extra.title ?? "Glasshouse delivery"),
    ts: extra.changed ?? now,
    snippet: extra.text ?? "Use the cradle at the silver alcove beside the moss basin.",
  };
  const port = fixture(() => [...hits, change]);
  const result = await recallDocuments(
    port,
    { question: extra.request ?? common, ...(extra.subjects ? { subjects: extra.subjects } : {}) },
    ctx,
    undefined,
    extra.joint
      ? () =>
          Promise.resolve([
            { from: "s0", edge: "co-support" as const, ref: hits[5]!, joint: [["s0", "s5"]] },
          ])
      : undefined,
    now,
  );
  expect(result.ids.slice(0, 3)).toEqual(["s0", "s1", "s2"]);
  expect(result.ids).toHaveLength(6);
  expect(port.search).toHaveBeenCalledTimes(1 + (extra.subjects?.length ?? 0));
  return result.ids;
}

it("treats translated months as labels without counting days or months as independent clues", async () => {
  const request = "Glasshouse lighting delivery in octobre";
  const text = "October. Use the cradle at the silver alcove beside the moss basin.";
  expect(await connectionPicks({ request, text })).toContain("new");
  expect(
    await connectionPicks({ request, text: text.replace("October", "November") }),
  ).not.toContain("new");
  expect(
    await connectionPicks({
      anchor: "Friday in October agenda",
      text: "Friday in October delivery",
    }),
  ).not.toContain("new");
});

it.each(["quarta-feira", "miércoles sábado"])(
  "does not mistake components of %s for event details",
  async (anchor) => {
    expect(await connectionPicks({ anchor, text: anchor + " delivery" })).not.toContain("new");
  },
);
it("matches the accentless and accented forms of a month", () => {
  expect(words("fevrier")).toEqual(words("Février"));
});
it("scores translated full month names in titles without assigning them to bare numbers", async () => {
  const port = fixture(() => [ref("first", "Autumn meeting"), ref("label", "October meeting")]);
  const pick = async (question: string) =>
    (await recallDocuments(port, { question, limit: 1 }, ctx)).ids;
  expect(await pick("meeting 10 oktober")).toEqual(["label"]);
  expect(await pick("meeting 10")).toEqual(["first"]);
});
it("recovers a recent connection in the last reads without another search", async () => {
  expect(await connectionPicks()).toContain("new");
});
it("keeps evidence with an explicit date, reference or corroborating search", async () => {
  for (const opts of [
    { request: "Glasshouse lighting delivery as of 2021" },
    { request: "Glasshouse lighting delivery before the move" },
    { title: "Glasshouse delivery GL112" },
    { subjects: ["delivery"] },
  ])
    expect(await connectionPicks(opts)).not.toContain("new");
});
it("ignores a weak connection, a repeated footer, an old change or a future one", async () => {
  for (const opts of [
    { text: "A replacement crate for the west lawn" },
    { text: "Copy 7. Cafeteria supplies." },
    { shared: true },
    { changed: Date.parse("2025-01-01T10:00:00Z") },
    { changed: Date.parse("2026-05-23T10:00:00Z") },
  ])
    expect(await connectionPicks(opts)).not.toContain("new");
});

it("requires the label of a named event and avoids reordering a particular past day", async () => {
  const text = "July. Tuesday. Use the cradle at the silver alcove beside the moss basin.";
  const request = "Glasshouse lighting delivery in July";
  expect(await connectionPicks({ request, text })).toContain("new");
  for (const request of [
    "Glasshouse lighting delivery last Tuesday",
    "Glasshouse lighting delivery in June",
    "Glasshouse lighting delivery on 8 July",
  ]) {
    expect(await connectionPicks({ request, text })).not.toContain("new");
  }
});
it("protects a completed group while leaving an unrelated slot available", async () => {
  const ids = await connectionPicks({ joint: true });
  expect(ids).toEqual(expect.arrayContaining(["s0", "s5", "new"]));
});
it.each([
  "on March 18",
  "on Mar. 18",
  "last Tuesday",
  "le 18 mars",
  "le mardi précédent",
  "el 18 de marzo",
  "am 18. März",
  "18 aprile",
  "10 oktober",
  "na terça-feira",
  "3月18日",
])("keeps the historic selection %s", async (when) => {
  const ids = await connectionPicks({ request: "Glasshouse lighting delivery " + when });
  expect(ids).not.toContain("new");
});
