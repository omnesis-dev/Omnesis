// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { expect, it, vi } from "vitest";
import { recallDocuments, recallTool } from "./knowledge-recall.js";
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
  search: vi.fn(async ({ query: q }) => ({ query: q, durationMs: 1, results: query(q) })),
});
const batch = () =>
  ({
    name: "fetch_many",
    schema: {} as never,
    description: "",
    invoke: vi.fn(async () => ({ kind: "document.batch" as const, items: [] })),
  }) satisfies ToolHandle;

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

it("uses a previously read document as a lead without spending another read on it", async () => {
  const port = fixture((q) =>
    q === "TM-509"
      ? [ref("record", "TM509"), ref("receipt", "TM-509")]
      : [ref("record", "Travel box TM-509")],
  );
  const fetch = batch();
  const tool = recallTool(port, fetch, () => true);
  expect(
    await tool.invoke({ question: "Travel box", alreadyRead: ["record"], limit: 1 }, ctx),
  ).toMatchObject({ kind: "document.batch" });
  expect(fetch.invoke).toHaveBeenCalledWith(
    { documents: [{ documentId: "receipt", maxContentChars: 2048 }] },
    expect.objectContaining(ctx),
  );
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
  expect(related).toHaveBeenCalledWith(["hit0", "hit1", "hit2"]);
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

it("limits weak follow-up reads but can still reach the first new item after four seen results", async () => {
  const question = "Rope and canvas";
  const port = fixture(() =>
    ["a", "b", "c", "d", "e", "f"].map((id) => ref(id, "Rope and canvas")),
  );
  const follow = (alreadyRead: string[]) =>
    recallDocuments(port, { question, alreadyRead, limit: 2 }, ctx);
  expect((await follow(["a", "b", "c"])).ids).toEqual(["d"]);
  expect((await follow(["a", "b", "c", "d"])).ids).toEqual(["e"]);
  expect((await follow(["a", "b", "c", "d", "e", "f"])).ids).toEqual([]);
});
