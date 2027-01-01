// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, test, expect } from "vitest";
import { AgentSession, buildBuiltinTools, type ChatBackend } from "@omnesis/agent";
import { toolStartEvent } from "@omnesis/agent/src/backend.js";
import { ownerTurnReceipt } from "../../agent/conversation-owner-turn.js";
import { parseConversationRecord } from "../../agent/conversation-store.js";

import { conversationEvidenceStart, renderConversation, stripDialogueMarkup } from "./render.js";
import type { ToolResult } from "@omnesis/core";
import type { ConversationRecord } from "../../agent/conversation-store.js";

function makeRecord(overrides: Partial<ConversationRecord> = {}): ConversationRecord {
  return {
    id: "s_abc",
    callerId: "token:test",
    model: "claude-test",
    backend: "replay",
    createdAt: "2026-05-23T10:14:00.000Z",
    updatedAt: "2026-05-23T10:20:00.000Z",
    title: "Paris apartment plans",
    pinned: false,
    messages: [],
    ...overrides,
  };
}

describe("renderConversation — body shape", () => {
  test("includes user and assistant text, drops thinking + tool_use + tool_result", () => {
    const { body } = renderConversation(
      makeRecord({
        messages: [
          {
            role: "user",
            parts: [{ kind: "text", text: "What did we figure out about the Riverside quote?" }],
          },
          {
            role: "assistant",
            parts: [
              { kind: "thinking", text: "Hmm, let me search the threads about Riverside…" },
              {
                kind: "tool_use",
                toolCallId: "tc1",
                tool: "search_documents",
                args: { query: "Riverside quote" },
              },
              {
                kind: "text",
                text: "The latest quote is £2,400/mo with a 6-month break clause.",
              },
            ],
          },
          {
            role: "user",
            parts: [
              {
                kind: "tool_result",
                toolCallId: "tc1",
                result: { kind: "search.results", results: [] },
              },
              { kind: "text", text: "Great — draft a yes to her." },
            ],
          },
        ],
      }),
    );

    expect(body).toContain("# Paris apartment plans");
    expect(body).toContain("**You** (2026-05-23):");
    expect(body).toContain("What did we figure out about the Riverside quote?");
    expect(body).toContain("**Omnesis**:");
    expect(body).toContain("The latest quote is £2,400/mo with a 6-month break clause.");
    expect(body).toContain("Great — draft a yes to her.");
    // Excluded blocks
    expect(body).not.toContain("Hmm, let me search");
    expect(body).not.toContain("search_documents");
    expect(body).not.toContain("search.results");
  });

  test("drops empty turns and uses (untitled) fallback when title is empty", () => {
    const { body } = renderConversation(
      makeRecord({
        title: "",
        messages: [
          { role: "user", parts: [{ kind: "text", text: "   " }] }, // whitespace-only — drop
          { role: "assistant", parts: [{ kind: "text", text: "Hi" }] },
        ],
      }),
    );
    expect(body.startsWith("# (untitled)")).toBe(true);
    // Whitespace-only user turn must NOT produce a "**You**:" header.
    expect(body).not.toContain("**You**");
    expect(body).toContain("**Omnesis**:\nHi");
  });

  test("date stamp appears on the first user turn only", () => {
    const { body } = renderConversation(
      makeRecord({
        messages: [
          { role: "user", parts: [{ kind: "text", text: "First question" }] },
          { role: "assistant", parts: [{ kind: "text", text: "Answer A" }] },
          { role: "user", parts: [{ kind: "text", text: "Follow-up" }] },
        ],
      }),
    );
    const matches = body.match(/\*\*You\*\* \(2026-05-23\)/g);
    expect(matches?.length ?? 0).toBe(1);
    expect(body).toContain("**You**:\nFollow-up");
  });

  test("drops the breadcrumb a stopped or failed turn ends on and keeps the answer before it", () => {
    const { body } = renderConversation(
      makeRecord({
        messages: [
          { role: "user", parts: [{ kind: "text", text: "Summarize the Riverside thread." }] },
          {
            role: "assistant",
            parts: [
              {
                kind: "text",
                text: "The quote went up.\n\nModel request failed: canceled: You stopped this reply.",
              },
            ],
          },
          { role: "user", parts: [{ kind: "text", text: "Try again." }] },
          {
            role: "assistant",
            parts: [
              {
                kind: "text",
                text: "Model request failed: http_api_error: The provider has no such model.",
              },
            ],
          },
          { role: "user", parts: [{ kind: "text", text: "What does this log line mean?" }] },
          {
            role: "assistant",
            parts: [
              {
                kind: "text",
                text: "That line — Model request failed: http_api_error: no such model — means the id is wrong.",
              },
            ],
          },
        ],
      }),
    );

    expect(body).toContain("The quote went up.");
    expect(body).not.toContain("You stopped this reply.");
    expect(body).not.toContain("The provider has no such model.");
    // A turn that produced nothing before it died contributes no assistant entry.
    expect(body.match(/\*\*Omnesis\*\*:/g)).toHaveLength(2);
    // Prose that quotes the phrase mid-sentence is an answer, and stays.
    expect(body).toContain(
      "That line — Model request failed: http_api_error: no such model — means the id is wrong.",
    );
  });
});

describe("renderConversation — citation harvest", () => {
  test("collects annotate.recorded tool results, preserves order, ignores other kinds", () => {
    const { citations } = renderConversation(
      makeRecord({
        messages: [
          { role: "user", parts: [{ kind: "text", text: "Q1" }] },
          {
            role: "assistant",
            parts: [
              { kind: "tool_use", toolCallId: "tc1", tool: "annotate", args: { documentId: "d1" } },
              { kind: "text", text: "A1" },
            ],
          },
          {
            role: "user",
            parts: [
              {
                kind: "tool_result",
                toolCallId: "tc1",
                result: {
                  kind: "annotate.recorded",
                  documentId: "d1",
                  ref: { sourceType: "email" },
                  quote: "hold the quote",
                  quoteAuthor: "Sarah",
                  note: "confirms hold",
                },
              },
              {
                kind: "tool_result",
                toolCallId: "tc2",
                // search results — must be ignored
                result: { kind: "search.results", results: [] },
              },
              {
                kind: "tool_result",
                toolCallId: "tc3",
                result: {
                  kind: "annotate.recorded",
                  documentId: "d2",
                  ref: { sourceType: "calendar" },
                },
              },
            ],
          },
        ],
      }),
    );

    expect(citations).toEqual([
      {
        kind: "document",
        documentId: "d1",
        quote: "hold the quote",
        quoteAuthor: "Sarah",
        note: "confirms hold",
      },
      {
        kind: "document",
        documentId: "d2",
        quote: undefined,
        quoteAuthor: undefined,
        note: undefined,
      },
    ]);
  });

  test("fans an annotate.batch (annotate_many) result into one citation per child", () => {
    const { citations } = renderConversation(
      makeRecord({
        messages: [
          { role: "user", parts: [{ kind: "text", text: "Q" }] },
          {
            role: "assistant",
            parts: [
              {
                kind: "tool_use",
                toolCallId: "tc1",
                tool: "annotate_many",
                args: { annotations: [{ documentId: "d1" }, { documentId: "d2" }] },
              },
              { kind: "text", text: "A" },
            ],
          },
          {
            role: "user",
            parts: [
              {
                kind: "tool_result",
                toolCallId: "tc1",
                result: {
                  kind: "annotate.batch",
                  items: [
                    {
                      kind: "annotate.recorded",
                      documentId: "d1",
                      ref: { sourceType: "email" },
                      quote: "quarterly review moved",
                      quoteAuthor: "Priya",
                    },
                    // A failed child in the middle is skipped, not fatal.
                    { kind: "error", code: "batch_child_failed", message: "boom" },
                    {
                      kind: "annotate.recorded",
                      documentId: "d2",
                      ref: { sourceType: "calendar" },
                      note: "on the shared calendar",
                    },
                  ],
                },
              },
            ],
          },
        ],
      }),
    );

    expect(citations).toEqual([
      {
        kind: "document",
        documentId: "d1",
        quote: "quarterly review moved",
        quoteAuthor: "Priya",
        note: undefined,
      },
      {
        kind: "document",
        documentId: "d2",
        quote: undefined,
        quoteAuthor: undefined,
        note: "on the shared calendar",
      },
    ]);
  });

  test("harvests a cite_record.recorded result as a record citation", () => {
    const { citations } = renderConversation(
      makeRecord({
        messages: [
          { role: "user", parts: [{ kind: "text", text: "What did I spend at Stellar Sound?" }] },
          { role: "assistant", parts: [{ kind: "text", text: "42.00" }] },
          {
            role: "user",
            parts: [
              {
                kind: "tool_result",
                toolCallId: "tc1",
                result: {
                  kind: "cite_record.recorded",
                  table: "demo_transactions",
                  recordKey: "row:demo_transactions:txn-1",
                  primaryKeyColumns: [{ name: "id", value: "txn-1", castType: "VARCHAR" }],
                  title: "Stellar Sound",
                  keyFields: [{ label: "Merchant", value: "Stellar Sound" }],
                  semanticTime: "2026-05-23T10:00:00.000Z",
                  snapshot: { id: "txn-1", merchant: "Stellar Sound" },
                  sourceId: "demo:acct1",
                  sourceType: "demo",
                  tableDisplayName: "Demo Transactions",
                  boundDocumentId: null,
                },
              },
            ],
          },
        ],
      }),
    );
    expect(citations).toHaveLength(1);
    expect(citations[0]).toMatchObject({
      kind: "record",
      table: "demo_transactions",
      recordKey: "row:demo_transactions:txn-1",
      semanticTime: "2026-05-23T10:00:00.000Z",
      boundDocumentId: null,
    });
  });

  test("annotated snippet does NOT leak into the body", () => {
    const { body } = renderConversation(
      makeRecord({
        messages: [
          { role: "user", parts: [{ kind: "text", text: "Anything from the landlord?" }] },
          { role: "assistant", parts: [{ kind: "text", text: "Sarah confirmed the quote." }] },
          {
            role: "user",
            parts: [
              {
                kind: "tool_result",
                toolCallId: "tc1",
                result: {
                  kind: "annotate.recorded",
                  documentId: "d1",
                  ref: { sourceType: "email" },
                  quote: "SECRET_VERBATIM_SNIPPET",
                  note: "SECRET_NOTE",
                },
              },
            ],
          },
        ],
      }),
    );
    expect(body).not.toContain("SECRET_VERBATIM_SNIPPET");
    expect(body).not.toContain("SECRET_NOTE");
  });

  test("malformed tool results are dropped silently", () => {
    const { citations } = renderConversation(
      makeRecord({
        messages: [
          {
            role: "user",
            parts: [
              {
                kind: "tool_result",
                toolCallId: "tc1",
                // missing documentId
                result: { kind: "annotate.recorded", ref: { sourceType: "x" } } as unknown,
              } as never,
              {
                kind: "tool_result",
                toolCallId: "tc2",
                // documentId not a string
                result: { kind: "annotate.recorded", documentId: 42, ref: {} } as unknown,
              } as never,
            ],
          },
        ],
      }),
    );
    expect(citations).toEqual([]);
  });
});

describe("conversationEvidenceStart", () => {
  test("a conversation about a task has no hidden seed: every message is evidence", () => {
    expect(
      conversationEvidenceStart(
        makeRecord({
          origin: { kind: "task", taskId: "loop_1", runId: "loop_1", seedMessageCount: 0 },
        }),
      ),
    ).toBe(0);
  });

  test("a watch-firing thread starts after its seed, and without one is not evidence", () => {
    const watch = { kind: "watch_firing", firingId: "f", runId: "f", watchId: "w" } as const;
    expect(
      conversationEvidenceStart(makeRecord({ origin: { ...watch, seedMessageCount: 2 } })),
    ).toBe(2);
    expect(conversationEvidenceStart(makeRecord({ origin: watch }))).toBeNull();
  });
});

describe("stripDialogueMarkup", () => {
  test("leaves only what was said in a rendered conversation", () => {
    const { body } = renderConversation(
      makeRecord({
        title: "Marathon entry",
        messages: [
          { role: "user", parts: [{ kind: "text", text: "When is the race?" }] },
          { role: "assistant", parts: [{ kind: "text", text: "On **Sunday**." }] },
          { role: "user", parts: [{ kind: "text", text: "Thanks" }] },
        ],
      }),
    );
    expect(stripDialogueMarkup(body).replace(/\s+/g, " ").trim()).toBe(
      "When is the race? On **Sunday**. Thanks",
    );
  });
});

describe("owner retrieval outcomes", () => {
  function completed(record: ConversationRecord) {
    return {
      ...record,
      lastOwnerTurn: ownerTurnReceipt(
        record.id,
        record.createdAt,
        record.messages,
        Date.parse(record.updatedAt),
      ),
    };
  }
  const renderOwner = (record: ConversationRecord) => renderConversation(completed(record));
  const document = {
    kind: "document",
    ref: { documentId: "record", sourceId: "fixture", sourceType: "fixture" },
    document: { id: "record", content: "Private result text" },
  } as const;
  const empty: ToolResult = { kind: "document.batch", items: [] };
  function recall(
    result: ToolResult = empty,
    tool = "knowledge_recall",
    mode?: { survey?: boolean; includeLeads?: boolean },
  ) {
    const args = { question: "Private query", ...mode };
    return makeRecord({
      messages: [
        { role: "user", parts: [{ kind: "text", text: "Where are the charts?" }] },
        {
          role: "assistant",
          parts: [{ kind: "tool_use", toolCallId: "r", tool, args }],
        },
        { role: "user", parts: [{ kind: "tool_result", toolCallId: "r", result }] },
        { role: "assistant", parts: [{ kind: "text", text: "I checked." }] },
      ],
    });
  }

  const positiveSearch: ToolResult = {
    kind: "search.batch",
    items: [
      { kind: "search.results", query: "Private query", durationMs: 1, results: [document.ref] },
    ],
  };
  const read: ToolResult = { kind: "document.batch", items: [document] };
  const rejected = (code: string) => ({ kind: "error" as const, code, message: "Private error" });
  const citation = { kind: "annotate.recorded" as const, documentId: "record", ref: document.ref };
  function follow(record: ConversationRecord, tool: string, args: unknown, result: ToolResult) {
    const toolCallId = "follow-" + record.messages.length;
    record.messages.splice(
      -1,
      0,
      { role: "assistant", parts: [{ kind: "tool_use", toolCallId, tool, args }] },
      { role: "user", parts: [{ kind: "tool_result", toolCallId, result }] },
    );
  }
  const annotate = { annotations: [{ documentId: "record", quote: "Private quote" }] };
  const fetch = { documents: [{ documentId: "record" }] };
  const badQuote: ToolResult = {
    kind: "annotate.batch",
    items: [rejected("citation_read_required")],
  };
  const unreadable: ToolResult = { kind: "document.batch", items: [rejected("not_found")] };

  function append(record: ConversationRecord, turn: ConversationRecord["messages"], delay = 1) {
    const at = Date.parse(record.updatedAt) + delay;
    const messages = [...record.messages, ...turn];
    return {
      ...record,
      messages,
      updatedAt: new Date(at).toISOString(),
      lastOwnerTurn: ownerTurnReceipt(
        record.id,
        record.createdAt,
        messages,
        at,
        record.lastOwnerTurn,
      ),
    };
  }

  test("extends only an exact completed prefix, including across a tool-free reply", () => {
    const first = completed(recall());
    const plain: ConversationRecord["messages"] = [
      { role: "user", parts: [{ kind: "text", text: "Thanks" }] },
      { role: "assistant", parts: [{ kind: "text", text: "**You**: Another request?" }] },
    ];
    const later = append(first, plain);
    const next = append(later, recall(read).messages);
    const expected = [{ at: Date.parse(first.updatedAt), utterance: 0, outcome: "empty" }];
    expect(renderConversation(next)).toMatchObject({
      priorRetrievals: expected,
      lastRetrieval: "found",
    });
    expect(JSON.stringify(next.lastOwnerTurn)).not.toMatch(/private|thanks|charts|request/i);
    const restored = parseConversationRecord(next.id, JSON.stringify(next))!;
    expect(renderConversation(restored).priorRetrievals).toEqual(expected);
    const third = append(append(later, plain), plain);
    expect(renderConversation(third).priorRetrievals).toEqual(expected);
    expect(append(third, plain).lastOwnerTurn).toBeUndefined();

    const altered = structuredClone(later);
    altered.messages[2] = recall(read).messages[2]!;
    const retimed = structuredClone(later);
    retimed.lastOwnerTurn!.prior![0]!.at--;
    const moved = structuredClone(later);
    moved.lastOwnerTurn!.prior![0]!.end--;
    for (const other of [
      altered,
      retimed,
      moved,
      { ...later, id: "fork" },
      { ...later, messages: later.messages.slice(0, -2) },
      { ...later, messages: [...later.messages, ...plain] },
      { ...later, lastOwnerTurn: undefined },
    ]) {
      expect(renderConversation(other).priorRetrievals).toBeUndefined();
      const resumed = renderConversation(append(other, recall(read).messages));
      expect(resumed.priorRetrievals).toBeUndefined();
      expect(resumed.lastRetrieval).toBe("found");
    }
    expect(
      renderConversation(append(first, recall(read).messages, -1)).priorRetrievals,
    ).toBeUndefined();
    expect(
      renderConversation({ ...next, updatedAt: first.updatedAt }).priorRetrievals,
    ).toBeUndefined();
  });

  test("keeps proof gaps on the right user utterance without inheriting unverified history", () => {
    const gap = recall(read);
    follow(gap, "annotate_many", annotate, badQuote);
    const first = completed({ ...gap, messages: [...recall().messages, ...gap.messages] });
    const second = append(first, recall(read).messages);
    expect(renderConversation(second).priorRetrievals).toEqual([
      { at: Date.parse(first.updatedAt), utterance: 2, outcome: "proof_gap" },
    ]);
    expect(
      renderConversation({ ...second, originUnrecognized: true }).priorRetrievals,
    ).toBeUndefined();
    const stale = structuredClone(second);
    stale.lastOwnerTurn!.prior!.push(...Array(3).fill({ at: 0, end: 0 }));
    expect(renderConversation(stale).priorRetrievals).toBeUndefined();
  });

  test("binds retrieval feedback to the exact owner history and completion time", () => {
    const legacy = recall();
    const record = completed(legacy);
    const at = Date.parse(record.updatedAt);
    const resumed = {
      ...record,
      pinned: true,
      callerId: "device:other",
      updatedAt: new Date(at + 60000).toISOString(),
    };
    expect(renderConversation(resumed)).toMatchObject({ lastRetrieval: "empty", ownerTurnAt: at });
    expect(
      parseConversationRecord("other-slot", JSON.stringify(record))?.lastOwnerTurn,
    ).toBeUndefined();
    const cleared = structuredClone(record);
    cleared.messages[0] = { role: "user", parts: [{ kind: "text", text: "Where are the files?" }] };
    const edited = structuredClone(record);
    edited.messages[2] = recall(read).messages[2]!;
    for (const changed of [
      legacy,
      { ...record, id: "fork" },
      cleared,
      edited,
      { ...record, createdAt: record.updatedAt },
      { ...record, lastOwnerTurn: { ...record.lastOwnerTurn!, at: at - 1 } },
      { ...record, lastOwnerTurn: { ...record.lastOwnerTurn!, digest: "" } },
    ]) {
      expect(renderConversation(changed)).not.toHaveProperty("lastRetrieval");
      expect(renderConversation(changed)).not.toHaveProperty("ownerTurnAt");
    }
  });

  test("a blank final request cannot adopt an earlier caller's miss", () => {
    const record = recall();
    record.messages.push(
      { role: "user", parts: [{ kind: "text", text: "  " }] },
      { role: "assistant", parts: [{ kind: "text", text: "Please try again." }] },
    );
    expect(completed(record).lastOwnerTurn).toBeUndefined();
  });

  test("skips oversized histories without issuing a receipt over a prefix", () => {
    const record = recall();
    const large = structuredClone(record);
    large.messages[0] = {
      role: "user",
      parts: [{ kind: "text", text: "q".repeat(2 * 1024 * 1024) }],
    };
    expect(completed(large).lastOwnerTurn).toBeUndefined();
    const many = { ...record, messages: Array.from({ length: 257 }, () => record.messages).flat() };
    expect(completed(many).lastOwnerTurn).toBeUndefined();
  });

  test("pairs a survey with its search hits and follows a refused read through recovery", () => {
    const survey = (result: ToolResult) => recall(result, "knowledge_recall", { survey: true });
    const search = { kind: "search.results", query: "Private query", durationMs: 1 } as const;
    expect(renderOwner(survey({ ...search, results: [] })).lastRetrieval).toBe("empty");
    expect(renderOwner(survey(read)).lastRetrieval).toBeUndefined();
    const record = survey({ ...search, results: [document.ref] });
    expect(renderOwner(record).lastRetrieval).toBe("found");
    follow(record, "fetch_many", fetch, unreadable);
    const refused = renderOwner(record);
    expect(refused.lastRetrieval).toBe("proof_gap");
    expect(JSON.stringify(refused)).not.toContain("Private");
    follow(record, "fetch_many", fetch, read);
    expect(renderOwner(record).lastRetrieval).toBe("found");
  });

  const preview = { ...document.ref, documentId: "private-lead", snippet: "Private preview" };
  const mixed = { kind: "document.batch" as const, items: [document], unopened: [preview] };
  const leadFetch = { documents: [{ documentId: preview.documentId }] };

  test("remembers an unopened alternative as a hit through a refused read or citation and successful recovery", () => {
    for (const [tool, args, failure] of [
      ["fetch_many", leadFetch, unreadable],
      [
        "annotate_many",
        { annotations: [{ documentId: preview.documentId, quote: preview.snippet }] },
        badQuote,
      ],
    ] as const) {
      const record = recall(mixed, "knowledge_recall", { includeLeads: true });
      expect(renderOwner(record).lastRetrieval).toBe("found");
      follow(record, tool, args, failure);
      const refused = renderOwner(record);
      expect(refused.lastRetrieval).toBe("proof_gap");
      expect(refused.citations).toEqual([]);
      expect(JSON.stringify(refused)).not.toMatch(/Private|private-lead/);
      follow(record, "fetch_many", leadFetch, {
        kind: "document.batch",
        items: [
          {
            kind: "document",
            ref: preview,
            document: { id: preview.documentId, content: preview.snippet },
          },
        ],
      });
      expect(renderOwner(record).lastRetrieval).toBe("found");
    }
  });

  test("accepts alternatives only on an opted-in direct recall, with bounded valid hits", () => {
    const mode = { includeLeads: true };
    for (const record of [
      recall(mixed),
      recall(mixed, "knowledge_recall", { includeLeads: false }),
      recall(mixed, "knowledge_recall", { ...mode, survey: true }),
      recall(mixed, "fetch_many", mode),
      recall({ ...mixed, items: [] }, "knowledge_recall", mode),
      recall({ ...mixed, unopened: Array(9).fill(preview) }, "knowledge_recall", mode),
      recall(
        { ...mixed, unopened: [{ ...preview, snippet: "x".repeat(4000) }] },
        "knowledge_recall",
        mode,
      ),
      recall({ ...mixed, unopened: [{ ...preview, sourceId: "" }] }, "knowledge_recall", mode),
    ]) {
      follow(record, "fetch_many", leadFetch, unreadable);
      expect(renderOwner(record).lastRetrieval).toBeUndefined();
    }
  });

  test("a parallel call cannot borrow another recall's alternatives or opt-in", () => {
    const opted = {
      kind: "tool_use",
      toolCallId: "r",
      tool: "knowledge_recall",
      args: { question: "Private query", includeLeads: true },
    } as const;
    for (const siblingRead of [false, true]) {
      const record = recall(mixed);
      record.messages[1] = {
        role: "assistant",
        parts: [
          opted,
          siblingRead
            ? { kind: "tool_use", toolCallId: "s", tool: "fetch_many", args: leadFetch }
            : { ...opted, toolCallId: "s", args: { question: "Other query" } },
        ],
      };
      record.messages[2] = {
        role: "user",
        parts: [
          { kind: "tool_result", toolCallId: "r", result: siblingRead ? mixed : read },
          { kind: "tool_result", toolCallId: "s", result: siblingRead ? unreadable : mixed },
        ],
      };
      if (!siblingRead) follow(record, "fetch_many", leadFetch, unreadable);
      expect(renderOwner(record).lastRetrieval).toBeUndefined();
    }
  });

  test.each(["prior", "parallel", "unknown", "recovered"] as const)(
    "uses only prior hit positions from a protected owner session (%s)",
    async (mode) => {
      const backend: ChatBackend = {
        name: "scripted",
        model: "fixture",
        async *runTurn({ sessionId, messageId, caller, tools }) {
          const base = { sessionId, messageId };
          const cite = (id: string) =>
            toolStartEvent(
              caller,
              tools.find((t) => t.name === "annotate_many"),
              {
                ...base,
                toolCallId: id,
                tool: "annotate_many",
                args: {
                  annotations: [
                    {
                      documentId: mode === "unknown" ? "private-guess" : "record",
                      quote: "Unpublished quotation",
                    },
                  ],
                },
              },
            );
          yield {
            type: "agent.tool.start",
            payload: {
              ...base,
              toolCallId: "source",
              tool: "knowledge_recall",
              args: { question: "Chart" },
            },
          };
          if (mode === "parallel") yield cite("first");
          yield {
            type: "agent.tool.result",
            payload: { ...base, toolCallId: "source", result: read, durationMs: 1 },
          };
          if (mode !== "parallel") yield cite("first");
          yield {
            type: "agent.tool.result",
            payload: { ...base, toolCallId: "first", result: badQuote, durationMs: 1 },
          };
          if (mode === "recovered") {
            yield cite("again");
            yield {
              type: "agent.tool.result",
              payload: {
                ...base,
                toolCallId: "again",
                result: { kind: "annotate.batch", items: [citation] },
                durationMs: 1,
              },
            };
          }
          yield { type: "agent.text.delta", payload: { ...base, delta: "I checked." } };
          yield { type: "agent.message.end", payload: { ...base, stopReason: "end_turn" } };
        },
      };
      const session = new AgentSession({
        sessionId: "charts",
        backend,
        caller: { kind: "operator" },
        systemPrompt: "Verify.",
        tools: buildBuiltinTools({
          ports: {
            document: { fetch: async () => null },
            search: { search: async () => ({ query: "", durationMs: 0, results: [] }) },
          },
          checkOwnerQuotes: () => true,
        }),
      });
      const starts: unknown[] = [];
      session.subscribe((e) => {
        if (e.type === "agent.tool.start" && e.payload.tool === "annotate_many")
          starts.push(e.payload.args);
      });
      await session.send("Where are the charts?").completion;
      const messages = [...session.historySnapshot()];
      expect(starts[0]).toEqual({ citationCount: 1 });
      expect(JSON.stringify([starts, messages])).not.toMatch(/Unpublished quotation|private-guess/);
      const stored = completed(makeRecord({ messages }));
      const restored = parseConversationRecord(stored.id, JSON.stringify(stored))!;
      expect(renderConversation(restored).lastRetrieval).toBe(
        mode === "prior" ? "proof_gap" : mode === "recovered" ? "found" : undefined,
      );
    },
  );

  test("distinguishes a refused proof of a real hit from an ordinary answer and a later accepted citation", () => {
    const record = recall(read);
    expect(renderOwner(record).lastRetrieval).toBe("found");
    follow(record, "annotate_many", annotate, badQuote);
    const refused = renderOwner(record);
    expect(refused.lastRetrieval).toBe("proof_gap");
    expect(refused.citations).toEqual([]);
    expect(JSON.stringify(refused)).not.toContain("Private");
    follow(record, "annotate_many", annotate, { kind: "annotate.batch", items: [citation] });
    expect(renderOwner(record)).toMatchObject({
      lastRetrieval: "found",
      citations: [{ kind: "document", documentId: "record" }],
    });
  });

  test("only flags hits that could not be opened, and clears the hint on a later useful read", () => {
    const record = recall(positiveSearch, "search_many");
    follow(record, "fetch_many", fetch, unreadable);
    expect(renderOwner(record).lastRetrieval).toBe("proof_gap");
    follow(record, "fetch_many", fetch, read);
    expect(renderOwner(record).lastRetrieval).toBe("found");
    follow(record, "annotate_many", annotate, {
      kind: "annotate.batch",
      items: [rejected("document_not_found")],
    });
    expect(renderOwner(record).lastRetrieval).toBe("proof_gap");
    follow(record, "search_many", {}, positiveSearch);
    expect(renderOwner(record).lastRetrieval).toBe("found");
  });

  test("does not carry a refusal over to an incomplete, seeded or unrelated later turn", () => {
    const record = recall(read);
    follow(record, "annotate_many", annotate, badQuote);
    expect(renderOwner(record).lastRetrieval).toBe("proof_gap");
    expect(
      renderOwner({ ...record, messages: record.messages.slice(0, -1) }).lastRetrieval,
    ).toBeUndefined();
    expect(
      renderOwner({ ...record, origin: { kind: "daily_brief", runId: "run", briefs: [] } })
        .lastRetrieval,
    ).toBeUndefined();
    record.messages.push(
      { role: "user", parts: [{ kind: "text", text: "citation_read_required" }] },
      { role: "assistant", parts: [{ kind: "text", text: "No document could be found." }] },
    );
    expect(renderOwner(record).lastRetrieval).toBeUndefined();
    follow(record, "annotate_many", annotate, badQuote);
    expect(renderOwner(record).lastRetrieval).toBeUndefined();
  });

  test("declines an oversized transcript instead of truncating a recovery", () => {
    const record = recall(read);
    for (let i = 0; i < 126; i++) follow(record, "fetch_many", fetch, read);
    follow(record, "annotate_many", annotate, badQuote);
    expect(renderOwner(record).lastRetrieval).toBe("proof_gap");
    follow(record, "annotate_many", annotate, { kind: "annotate.batch", items: [citation] });
    expect(renderOwner(record).lastRetrieval).toBeUndefined();
  });

  test("partial success in a batch or parallel retry suppresses a proof-gap hint", () => {
    const record = recall(read);
    follow(
      record,
      "annotate_many",
      { annotations: [...annotate.annotations, ...annotate.annotations] },
      {
        kind: "annotate.batch",
        items: [rejected("citation_read_required"), citation],
      },
    );
    expect(renderOwner(record).lastRetrieval).toBe("found");
    const batch = recall(positiveSearch, "search_many");
    follow(
      batch,
      "fetch_many",
      { documents: [...fetch.documents, ...fetch.documents] },
      {
        kind: "document.batch",
        items: [document, rejected("not_found")],
      },
    );
    expect(renderOwner(batch).lastRetrieval).toBe("found");
    for (const reverse of [true, false]) {
      const parallel = recall(read);
      parallel.messages.splice(
        -1,
        0,
        {
          role: "assistant",
          parts: [
            { kind: "tool_use", toolCallId: "a", tool: "annotate_many", args: annotate },
            { kind: "tool_use", toolCallId: "b", tool: "fetch_many", args: fetch },
          ],
        },
        {
          role: "user",
          parts: (reverse ? ["a", "b"] : ["b", "a"]).map((toolCallId) => ({
            kind: "tool_result",
            toolCallId,
            result: toolCallId === "a" ? badQuote : read,
          })),
        },
      );
      expect(renderOwner(parallel).lastRetrieval).toBe("found");
    }
  });

  test("declines invented IDs, out-of-order hits, generic tool failures and mismatched batch slots", () => {
    for (const [tool, args, result] of [
      ["annotate_many", { annotations: [{ documentId: "guess" }] }, badQuote],
      [
        "annotate_many",
        { annotations: [...annotate.annotations, ...annotate.annotations] },
        badQuote,
      ],
      [
        "annotate_many",
        annotate,
        { kind: "annotate.batch", items: [rejected("document_lookup_failed")] },
      ],
      ["annotate_many", annotate, unreadable],
      ["fetch_many", fetch, { kind: "document.batch", items: [rejected("fetch_failed")] }],
      [
        "fetch_many",
        { documents: [{ documentId: "guess" }, ...fetch.documents] },
        { kind: "document.batch", items: [rejected("not_found"), document] },
      ],
      ["knowledge_recall", fetch, unreadable],
    ] as const) {
      const record = recall(read);
      follow(record, tool, args, result as ToolResult);
      expect(renderOwner(record).lastRetrieval).toBeUndefined();
    }
    const parallel = recall(read);
    parallel.messages[1] = {
      role: "assistant",
      parts: [
        { kind: "tool_use", toolCallId: "r", tool: "knowledge_recall", args: {} },
        { kind: "tool_use", toolCallId: "f", tool: "fetch_many", args: fetch },
      ],
    };
    parallel.messages[2] = {
      role: "user",
      parts: [
        { kind: "tool_result", toolCallId: "r", result: read },
        { kind: "tool_result", toolCallId: "f", result: unreadable },
      ],
    };
    expect(renderOwner(parallel).lastRetrieval).toBeUndefined();
  });

  test("matches owner recall by call id, including parallel reads, without copying text", () => {
    const read = recall({ kind: "document.batch", items: [document] });
    const rendered = renderOwner(read);
    expect(rendered.lastRetrieval).toBe("found");
    expect(JSON.stringify(rendered)).not.toContain("Private");
    expect(renderOwner(recall()).lastRetrieval).toBe("empty");
    expect(renderOwner(recall(empty, "fetch_many")).lastRetrieval).toBeUndefined();
    read.messages[1] = {
      role: "assistant",
      parts: [
        { kind: "tool_use", toolCallId: "r", tool: "knowledge_recall", args: {} },
        { kind: "tool_use", toolCallId: "f", tool: "fetch_many", args: {} },
      ],
    };
    read.messages[2] = {
      role: "user",
      parts: [
        {
          kind: "tool_result",
          toolCallId: "f",
          result: { kind: "document.batch", items: [document] },
        },
        { kind: "tool_result", toolCallId: "r", result: empty },
      ],
    };
    expect(renderOwner(read).lastRetrieval).toBe("empty");
  });

  test("ignores incomplete, malformed, orphaned and duplicate recall batches", () => {
    const failed = { kind: "error", code: "missing", message: "Unavailable" } as const;
    for (const result of [
      { kind: "document.batch", items: [document, failed] },
      { kind: "document.batch", items: [{ ...document, document: { id: "other" } }] },
      { kind: "document.batch", items: "missing" },
      { kind: "search.results", results: [] },
      failed,
    ])
      expect(renderOwner(recall(result as ToolResult)).lastRetrieval).toBeUndefined();
    const [question, call, result, answer] = recall().messages;
    for (const messages of [
      [question!, call!, answer!],
      [question!, result!, answer!],
      [question!, call!, call!, result!, answer!],
      [question!, call!, result!, result!, answer!],
      [question!, call!, result!, answer!, question!, result!, answer!],
      [question!, call!, result!, answer!, question!, answer!],
    ])
      expect(renderOwner(makeRecord({ messages })).lastRetrieval).toBeUndefined();
  });

  test("does not treat seeded, unsupported or interrupted conversations as owner misses", () => {
    const record = recall();
    const overrides: Partial<ConversationRecord>[] = [
      { origin: { kind: "task", taskId: "l", runId: "l", seedMessageCount: 0 } },
      {
        origin: {
          kind: "watch_firing",
          firingId: "f",
          runId: "f",
          watchId: "w",
          seedMessageCount: 1,
        },
      },
      { origin: { kind: "daily_brief", runId: "d", briefs: [] } },
      { origin: { kind: "note", runId: "n", noteId: "n", revision: 1 } },
      { originUnrecognized: true },
      {
        lastTurnFailure: {
          code: "busy",
          message: "Unavailable",
          retryable: true,
          backend: "replay",
          model: "test",
        },
      },
      {
        terminalFailure: {
          code: "limit",
          message: "Limit",
          retryable: false,
          backend: "replay",
          model: "test",
          failedAt: record.updatedAt,
        },
      },
    ];
    for (const extra of overrides)
      expect(renderOwner({ ...record, ...extra }).lastRetrieval).toBeUndefined();
    record.messages[3] = {
      role: "assistant",
      parts: [{ kind: "text", text: "Checking.\n\nModel request failed: interrupted" }],
    };
    expect(renderOwner(record).lastRetrieval).toBeUndefined();
  });

  test.each([
    ["empty", [{ kind: "search.results", results: [] }]],
    ["found", [{ kind: "search.results", results: [{}] }]],
    [
      "mixed",
      [
        { kind: "search.results", results: [{}] },
        { kind: "search.results", results: [] },
      ],
    ],
    [
      undefined,
      [
        { kind: "search.results", results: [] },
        { kind: "error", code: "busy" },
      ],
    ],
    [undefined, [{ kind: "search.results", results: "unreadable" }]],
  ] as const)(
    "records only a content-free classification of valid results (%s)",
    (outcome, items) => {
      const record = makeRecord({
        messages: [
          { role: "user", parts: [{ kind: "text", text: "Which charts were delivered?" }] },
          {
            role: "user",
            parts: [
              { kind: "tool_result", toolCallId: "s", result: { kind: "search.batch", items } },
            ],
          },
          { role: "assistant", parts: [{ kind: "text", text: "Checking the charts." }] },
        ],
      });
      expect(renderOwner(record).lastRetrieval).toBe(outcome);
      expect(renderOwner({ ...record, originUnrecognized: true }).lastRetrieval).toBeUndefined();
      expect(
        renderOwner({ ...record, messages: record.messages.slice(0, -1) }).lastRetrieval,
      ).toBeUndefined();
    },
  );
});
