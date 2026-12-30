// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { renderConversation } from "../sources/omnesis-chat/render.js";
import { AgentService } from "./service.js";
import { FsConversationStore } from "./conversation-store.js";
import type { ChatBackend, ToolCaller } from "@omnesis/agent";
import type { WsEvent } from "@omnesis/core";

const services: AgentService[] = [];
const dirs: string[] = [];
function gate() {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}
async function setup(maxSessionsPerCaller?: number, brain?: boolean) {
  const dir = await mkdtemp(join(tmpdir(), "omnesis-controls-"));
  dirs.push(dir);
  const store = new FsConversationStore(dir);
  const turns: { text: string; finish: () => void }[] = [];
  const starts: ReturnType<typeof gate>[] = [];
  const start = (turn: number) => (starts[turn - 1] ??= gate());
  // Resolves when the backend receives its nth turn. A queued turn starts only
  // after the previous turn's transcript and receipt and its own claim are saved,
  // so how long that takes depends on the disk.
  const turnStarted = (turn: number) => start(turn).promise;
  const backend: ChatBackend = {
    name: "scripted",
    model: "scripted",
    async *runTurn(input, signal) {
      const wait = gate();
      turns.push({ text: input.userMessage, finish: wait.resolve });
      start(turns.length).resolve();
      const abort = () => wait.resolve();
      signal?.addEventListener("abort", abort, { once: true });
      try {
        if (input.userMessage.startsWith("Find the swatch")) {
          const ids = {
            sessionId: input.sessionId,
            messageId: input.messageId,
            toolCallId: input.messageId,
          };
          yield {
            type: "agent.tool.start",
            payload: { ...ids, tool: "search_many", args: { searches: [{ query: "swatch" }] } },
          };
          yield {
            type: "agent.tool.result",
            payload: {
              ...ids,
              result: {
                kind: "search.batch",
                items: [{ kind: "search.results", query: "swatch", durationMs: 1, results: [] }],
              },
              durationMs: 1,
            },
          };
        }
        if (input.userMessage === "Ask a question") {
          const tool = input.tools.find((t) => t.name === "ask_clarification")!;
          await tool.invoke(
            { question: "Which format?", choices: [{ label: "Table" }, { label: "Prose" }] },
            { sessionId: input.sessionId, messageId: input.messageId, abortSignal: signal },
          );
        }
        await wait.promise;
        if (!signal?.aborted)
          yield {
            type: "agent.text.delta",
            payload: {
              sessionId: input.sessionId,
              messageId: input.messageId,
              delta: "Scripted answer",
            },
          };
        yield {
          type: "agent.message.end",
          payload: {
            sessionId: input.sessionId,
            messageId: input.messageId,
            stopReason: signal?.aborted ? "canceled" : "end_turn",
          },
        };
      } finally {
        signal?.removeEventListener("abort", abort);
      }
    },
  };
  const create = () => {
    const service = new AgentService({
      backendFactory: () => backend,
      ports: {
        search: { search: async () => ({ query: "", durationMs: 0, results: [] }) },
        document: { fetch: async () => null },
      },
      systemPrompt: "test",
      ...(brain === undefined ? {} : { labEnabled: () => brain }),
      store,
      sessionIdGen: () => "controls-session",
      idleTimeoutMs: 60_000,
      maxSessionsPerCaller,
    });
    services.push(service);
    return service;
  };
  const service = create();
  // Finishing the scripted response only releases the backend. Wait for the active
  // batch's outcome write before reading receipts, even on a slow filesystem.
  const settleBatch = () => service["controls"].settle();
  return { service, create, store, turns, turnStarted, settleBatch };
}
afterEach(async () => {
  await Promise.all(services.splice(0).map((s) => s.dispose()));
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});
const request = (id: string, text: string) => ({
  clientMessageId: id,
  text,
  mode: "queue" as const,
});

it("drains durable followups after a legacy turn; retries do not duplicate turns", async () => {
  const h = await setup();
  const { sessionId } = await h.service.createSession("device:A");
  const emitted: WsEvent[] = [];
  h.service.subscribe("device:A", (_seq, event) => emitted.push(event));
  h.service.sendMessage("device:A", sessionId, "First");
  await h.service.submitMessage("device:B", sessionId, request("followup", "Second"));
  await h.service.submitMessage("device:B", sessionId, request("additional", "Third"));
  expect(h.turns.map((t) => t.text)).toEqual(["First"]);
  h.turns[0]!.finish();
  await h.turnStarted(2);
  expect(h.turns.map((t) => t.text)).toEqual(["First", "Second\n\nThird"]);
  const users = emitted.filter((event) => event.type === "agent.user.message");
  expect(users.map((event) => event.payload)).toEqual([
    { sessionId, userMessageId: expect.any(String), text: "First" },
    {
      sessionId,
      userMessageId: expect.any(String),
      text: "Second\n\nThird",
      submissionIds: ["followup", "additional"],
    },
  ]);
  const replayed: WsEvent[] = [];
  const unsubscribe = h.service.subscribe("device:B", (_seq, event) => replayed.push(event), 0);
  expect(replayed.filter((event) => event.type === "agent.user.message")).toEqual(users);
  unsubscribe();
  h.turns[1]!.finish();
  await h.settleBatch();
  expect((await h.store.load(sessionId))?.controls?.submissions[0]?.status).toBe("completed");
  await h.service.submitMessage("device:B", sessionId, request("followup", "Second"));
  expect(h.turns).toHaveLength(2);
  const record = await h.store.load(sessionId);
  expect(record?.messages.filter((m) => m.role === "user")).toHaveLength(2);
});

it("interrupts the current run and combines the correction with an older queued followup", async () => {
  const h = await setup();
  const { sessionId } = await h.service.createSession("device:A");
  h.service.sendMessage("device:A", sessionId, "First");
  await h.service.submitMessage("device:B", sessionId, request("followup", "Later"));
  await h.service.submitMessage("device:B", sessionId, {
    ...request("correction", "Correction"),
    mode: "interrupt",
  });
  await h.turnStarted(2);
  expect(h.turns.map((t) => t.text)).toEqual(["First", "Correction\n\nLater"]);
  h.turns[1]!.finish();
});

it("retains a question across restart and accepts text from an old client", async () => {
  const h = await setup();
  const { sessionId } = await h.service.createSession("device:A");
  h.service.sendMessage("device:A", sessionId, "Ask a question");
  await vi.waitFor(() =>
    expect(h.service.conversationControls(sessionId).pendingClarification?.question).toBe(
      "Which format?",
    ),
  );
  h.turns[0]!.finish();
  await vi.waitFor(() => expect(h.service.conversationControls(sessionId).busy).toBe(false));
  await h.service.dispose();
  const resumed = h.create();
  await resumed.createSession("device:B", { resumeFromId: sessionId });
  expect(resumed.conversationControls(sessionId).pendingClarification?.choices).toHaveLength(2);
  resumed.sendMessage("device:B", sessionId, "Prose");
  expect(resumed.conversationControls(sessionId).pendingClarification).toBeUndefined();
  h.turns[1]!.finish();
});

it("attributes the completed search to its author across mixed-audience restarts and queue saves", async () => {
  const h = await setup(undefined, true);
  const owner = { kind: "operator" } as const;
  const integration = { kind: "integration", slug: "fixture" } as const;
  const device = "device:A";
  let resumeFromId: string | undefined;
  async function search(
    service: AgentService,
    caller: ToolCaller | undefined,
    fromDevice = device,
    message = "Find the swatch",
  ) {
    const { sessionId } = await service.createSession(fromDevice, { caller, resumeFromId });
    resumeFromId = sessionId;
    const n = h.turns.length + 1;
    await service.submitMessage(fromDevice, sessionId, request("swatch-" + n, message), caller);
    await h.turnStarted(n);
    h.turns[n - 1]!.finish();
    await service["controls"].settle();
    await service.dispose();
    const record = (await h.store.load(sessionId))!;
    expect(record.messages.at(-1)).toMatchObject({ role: "assistant" });
    expect(record.controls?.submissions.at(-1)?.status).toBe("completed");
    return record;
  }
  const first = await search(h.service, owner);
  expect(renderConversation(first).lastRetrieval).toBe("empty");
  const plain = await search(h.create(), owner, "device:B", "Thanks");
  const prior = [{ at: first.lastOwnerTurn!.at, outcome: "empty", utterance: 0 }];
  expect(renderConversation(plain).priorRetrievals).toEqual(prior);
  expect(renderConversation(plain).lastRetrieval).toBeUndefined();
  const next = await search(h.create(), owner);
  expect(renderConversation(next)).toMatchObject({
    priorRetrievals: prior,
    lastRetrieval: "empty",
  });
  const second = await search(h.create(), integration);
  expect(second.messages.length).toBeGreaterThan(first.messages.length);
  expect(second.lastOwnerTurn).toBeUndefined();
  expect(renderConversation(second).lastRetrieval).toBeUndefined();
  expect(renderConversation(second).priorRetrievals).toBeUndefined();
  // An owner resume alone does not upgrade an integration's question.
  const resumed = h.create();
  await resumed.createSession("device:B", { caller: owner, resumeFromId });
  expect(renderConversation((await h.store.load(first.id))!).lastRetrieval).toBeUndefined();
  const returned = renderConversation(await search(resumed, owner));
  expect(returned.lastRetrieval).toBe("empty");
  expect(returned.priorRetrievals).toBeUndefined();
  expect(renderConversation(await search(h.create(), undefined)).lastRetrieval).toBeUndefined();
});

it("omits owner retrieval feedback with Brain disabled", async () => {
  const h = await setup(undefined, false);
  const caller = { kind: "operator" } as const;
  const { sessionId } = await h.service.createSession("device:A", { caller });
  h.service.sendMessage("device:A", sessionId, "Find the swatch", { caller });
  await h.turnStarted(1);
  h.turns[0]!.finish();
  await vi.waitFor(() => expect(h.service.conversationControls(sessionId).busy).toBe(false));
  const record = (await h.store.load(sessionId))!;
  expect(record.messages.at(-1)).toMatchObject({ role: "assistant" });
  expect(record.lastOwnerTurn).toBeUndefined();
});

it("preserves the queued audience on disk while letting another device of that audience resume", async () => {
  const h = await setup();
  const caller = { kind: "integration" as const, slug: "fixture" };
  const { sessionId } = await h.service.createSession("device:A", { caller });
  h.service.sendMessage("device:A", sessionId, "Ask a question", { caller });
  await vi.waitFor(() =>
    expect(h.service.conversationControls(sessionId).pendingClarification).toBeDefined(),
  );
  await h.service.submitMessage("device:A", sessionId, request("waiting", "Later"), caller);
  h.turns[0]!.finish();
  await vi.waitFor(() => expect(h.service.conversationControls(sessionId).busy).toBe(false));
  await h.service.dispose();
  const saved = await h.store.load(sessionId);
  expect(saved?.controls?.queuedFor).toEqual(caller);
  const service = h.create();
  await expect(
    service.createSession("device:B", {
      resumeFromId: sessionId,
      caller: { kind: "operator" },
    }),
  ).rejects.toMatchObject({ code: "forbidden" });
  await service.createSession("device:C", { resumeFromId: sessionId, caller });
  expect(service.conversationControls(sessionId)).not.toHaveProperty("queuedFor");
  expect(service.conversationControls(sessionId).queuedMessages).toMatchObject([{ id: "waiting" }]);
  await service.sendQueuedNow("device:C", sessionId, ["waiting"], caller);
  await h.turnStarted(2);
  expect(h.turns[1]?.text).toBe("Later");
  h.turns[1]!.finish();
  await service["controls"].settle();
  expect((await h.store.load(sessionId))?.controls?.queuedFor).toBeUndefined();
});

it("keeps unattributed legacy queued text available for review without running it as the operator", async () => {
  const h = await setup();
  const id = "legacy-queue";
  const at = new Date().toISOString();
  await h.store.save({
    id,
    callerId: "device:A",
    createdAt: at,
    updatedAt: at,
    model: "scripted",
    backend: "scripted",
    title: "Agenda",
    messages: [],
    pinned: false,
    controls: { submissions: [{ ...request("q", "Before restart"), id: "q", status: "queued" }] },
  });
  await h.service.createSession("device:A", { resumeFromId: id, caller: { kind: "operator" } });
  expect(h.service.conversationControls(id).queuedMessages).toMatchObject([
    { id: "q", text: "Before restart", status: "failed" },
  ]);
  expect(h.turns).toHaveLength(0);
});

it("pauses queued work for a question and prioritizes its answer", async () => {
  const h = await setup();
  const { sessionId } = await h.service.createSession("device:A");
  h.service.sendMessage("device:A", sessionId, "Ask a question");
  await h.service.submitMessage("device:B", sessionId, request("later", "Later"));
  h.turns[0]!.finish();
  await vi.waitFor(() => expect(h.service.conversationControls(sessionId).busy).toBe(false));
  expect(h.turns).toHaveLength(1);
  const question = h.service.conversationControls(sessionId).pendingClarification!;
  await h.service.submitMessage("device:B", sessionId, {
    ...request("answer", "Table"),
    clarificationId: question.id,
  });
  await h.turnStarted(2);
  expect(h.turns.map((t) => t.text)).toEqual(["Ask a question", "Table\n\nLater"]);
  h.turns[1]!.finish();
});

it("reserves the start barrier against concurrent legacy sends", async () => {
  const h = await setup();
  const { sessionId } = await h.service.createSession("device:A");
  const saved = h.store.save.bind(h.store);
  const waiting = gate();
  const release = gate();
  let calls = 0;
  vi.spyOn(h.store, "save").mockImplementation(async (record) => {
    if (++calls === 2) {
      waiting.resolve();
      await release.promise;
    }
    await saved(record);
  });
  await h.service.submitMessage("device:A", sessionId, request("first", "Reserved"));
  await waiting.promise;
  expect(() => h.service.sendMessage("device:B", sessionId, "Race")).toThrow("queued message");
  release.resolve();
  await h.turnStarted(1);
  expect(h.turns.map((t) => t.text)).toEqual(["Reserved"]);
  h.turns[0]!.finish();
});

it("never persists a rejected submission through a concurrent legacy turn completion", async () => {
  const h = await setup();
  const { sessionId } = await h.service.createSession("device:A");
  h.service.sendMessage("device:A", sessionId, "First");
  const entered = gate();
  const release = gate();
  const save = h.store.save.bind(h.store);
  let rejectAcceptance = true;
  vi.spyOn(h.store, "save").mockImplementation(async (record) => {
    if (rejectAcceptance) {
      rejectAcceptance = false;
      entered.resolve();
      await release.promise;
      throw new Error("Acceptance storage failed");
    }
    await save(record);
  });
  // Observe entry into the real persistence path so the terminal snapshot is
  // definitely queued behind the held acceptance write before releasing it.
  const persistence = vi.spyOn(
    h.service as unknown as { persistConversation: (...args: unknown[]) => Promise<void> },
    "persistConversation",
  );
  const submission = h.service
    .submitMessage("device:B", sessionId, request("rejected", "Never accepted"))
    .catch((error: unknown) => error);
  await entered.promise;
  h.turns[0]!.finish();
  await vi.waitFor(() => expect(persistence).toHaveBeenCalledTimes(2));
  release.resolve();
  expect(await submission).toBeInstanceOf(Error);
  await vi.waitFor(() => expect(h.service.conversationControls(sessionId).busy).toBe(false));
  expect((await h.store.load(sessionId))?.controls?.submissions).toEqual([]);
  await h.service.dispose();
  const resumed = h.create();
  await resumed.createSession("device:A", { resumeFromId: sessionId });
  expect(resumed.conversationControls(sessionId).queuedMessages).toEqual([]);
  expect(h.turns.map((turn) => turn.text)).toEqual(["First"]);
});

it("keeps successful acceptance when an older terminal snapshot saves after it", async () => {
  const h = await setup();
  const { sessionId } = await h.service.createSession("device:A");
  h.service.sendMessage("device:A", sessionId, "First");
  const entered = gate();
  const release = gate();
  const save = h.store.save.bind(h.store);
  let holdAcceptance = true;
  vi.spyOn(h.store, "save").mockImplementation(async (record) => {
    if (holdAcceptance) {
      holdAcceptance = false;
      entered.resolve();
      await release.promise;
    }
    await save(record);
  });
  const persistence = vi.spyOn(
    h.service as unknown as { persistConversation: (...args: unknown[]) => Promise<void> },
    "persistConversation",
  );
  const submission = h.service.submitMessage("device:B", sessionId, request("next", "Second"));
  await entered.promise;
  h.turns[0]!.finish();
  await vi.waitFor(() => expect(persistence).toHaveBeenCalledTimes(2));
  release.resolve();
  await submission;
  await h.turnStarted(2);
  expect(h.turns.map((turn) => turn.text)).toEqual(["First", "Second"]);
  expect((await h.store.load(sessionId))?.controls?.submissions.map((item) => item.id)).toEqual([
    "next",
  ]);
  h.turns[1]!.finish();
});

it("interrupts once to send accumulated followups together and keeps receipts across restart", async () => {
  const h = await setup();
  const { sessionId } = await h.service.createSession("device:A");
  h.service.sendMessage("device:A", sessionId, "First");
  await h.service.submitMessage("device:A", sessionId, request("one", "Use a table."));
  await h.service.submitMessage("device:A", sessionId, request("two", "Include sources."));
  await h.service.sendQueuedNow("device:A", sessionId, ["one", "two"]);
  await h.turnStarted(2);
  expect(h.turns.map((t) => t.text)).toEqual(["First", "Use a table.\n\nInclude sources."]);
  h.turns[1]!.finish();
  await h.settleBatch();
  expect((await h.store.load(sessionId))?.controls?.submissions.map((s) => s.status)).toEqual([
    "completed",
    "completed",
  ]);
  await h.service.dispose();
  const resumed = h.create();
  await resumed.createSession("device:A", { resumeFromId: sessionId });
  await resumed.sendQueuedNow("device:A", sessionId, ["one", "two"]);
  await resumed.submitMessage("device:A", sessionId, request("two", "Include sources."));
  expect(h.turns).toHaveLength(2);
  const record = await h.store.load(sessionId);
  expect(record?.messages.filter((m) => m.role === "user")).toHaveLength(2);
});

it("keeps a queued turn interrupted by send now in the transcript without a retry", async () => {
  const h = await setup();
  const { sessionId } = await h.service.createSession("device:A");
  await h.service.submitMessage("device:A", sessionId, request("a", "Summarize the report."));
  await h.turnStarted(1);
  expect(h.turns.map((t) => t.text)).toEqual(["Summarize the report."]);
  await h.service.submitMessage("device:A", sessionId, request("b", "Only the totals."));
  await h.service.sendQueuedNow("device:A", sessionId, ["b"]);
  await h.turnStarted(2);
  expect(h.turns.map((t) => t.text)).toEqual(["Summarize the report.", "Only the totals."]);
  expect(h.service.conversationControls(sessionId).queuedMessages).toEqual([]);
  h.turns[1]!.finish();
  await h.settleBatch();
  expect((await h.store.load(sessionId))?.controls?.submissions.map((s) => s.status)).toEqual([
    "completed",
    "completed",
  ]);
  const record = await h.store.load(sessionId);
  expect(record?.messages.filter((m) => m.role === "user")).toHaveLength(2);
});

it("counts a session accepting durable work against the caller cap", async () => {
  const h = await setup(1);
  const { sessionId } = await h.service.createSession("device:A");
  const entered = gate();
  const release = gate();
  const save = h.store.save.bind(h.store);
  vi.spyOn(h.store, "save").mockImplementationOnce(async (record) => {
    entered.resolve();
    await release.promise;
    await save(record);
  });
  const accepting = h.service.submitMessage("device:A", sessionId, request("first", "Reserved"));
  await entered.promise;
  try {
    await expect(h.service.createSession("device:A")).rejects.toMatchObject({
      code: "session_cap_exceeded",
    });
  } finally {
    release.resolve();
    await accepting;
  }
  await h.turnStarted(1);
  expect(h.turns.map((turn) => turn.text)).toEqual(["Reserved"]);
  h.turns[0]!.finish();
});
