// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Database from "better-sqlite3";
import { afterEach, expect, it, vi } from "vitest";
import {
  AgentSession,
  HttpChatBackend,
  dispatchContext,
  type ChatBackend,
  type ToolCaller,
  type TurnInput,
} from "@omnesis/agent";
import { AGENT_TOOL_CARDS } from "@omnesis/core";
import {
  createDecisionPayloadTables,
  prepareDecisionPayloadErasureReader,
} from "../brain/decision-payload.js";
import { KNOWLEDGE_CONTEXT_READS } from "../brain/knowledge/context-reads.js";
import { createOpenLoop } from "../brain/storage/open-loops.js";
import { OPEN_LOOP_SOURCE_ID } from "../brain/open-loop-source/source-meta.js";
import { PreemptBuffer } from "../scheduler/preempt.js";
import { createFreshTestMemoryDatabase } from "../testing/fresh-database.js";
import { AgentService } from "./service.js";
import { buildSystemPrompt } from "./system-prompt.js";
import { prepareTurnContext, type TurnContextReads } from "./turn-context.js";
import type { RelatedOriginals } from "../brain/knowledge/related-originals.js";

const owner = { kind: "operator" } as const;
const client = "token:fixture";
const services: AgentService[] = [];

afterEach(async () => {
  vi.useRealTimers();
  for (const service of services.splice(0)) await service.dispose();
});

function fixture(
  reads: TurnContextReads & { relatedOriginals?: RelatedOriginals },
  knowledge = true,
  brain = () => false,
  tasks = () => false,
  recallTools = false,
) {
  const inputs: TurnInput[] = [];
  const events: unknown[] = [];
  let finished = Promise.withResolvers<void>();
  const backend: ChatBackend = {
    name: "fixture",
    model: "fixture",
    async *runTurn(input) {
      inputs.push(input);
      yield {
        type: "agent.message.end",
        payload: { sessionId: input.sessionId, messageId: input.messageId, stopReason: "end_turn" },
      };
    },
  };
  const service = new AgentService({
    ...reads,
    backendFactory: () => backend,
    systemPrompt: recallTools
      ? (_, { ownerRecall, refreshOwnerDate, timeZone }) =>
          buildSystemPrompt({
            brainEnabled: brain(),
            experimental: true,
            memoryWrites: true,
            ownerRecall,
            refreshOwnerDate,
            timeZone,
          })
      : "fixed",
    labEnabled: (id) => (id === "tasks" ? tasks() : id === "brain" && brain()),
    useBrainKnowledgeMode: knowledge ? "check_stale_claims" : "off",
    ports: {
      search: {
        search: async (q) => ({ query: q.query, durationMs: 1, results: [] }),
        originalsCurrent: () => true,
      },
      document: { fetch: async () => null, supportsKnowledgeAliases: recallTools },
    },
    broadcastEvent(event) {
      events.push(event);
      if (event.type === "agent.message.end") finished.resolve();
    },
  });
  services.push(service);
  const open = async (caller?: ToolCaller, timeZone?: string) =>
    (await service.createSession(client, { caller, timeZone })).sessionId;
  const send = (sessionId: string, text: string) => {
    finished = Promise.withResolvers<void>();
    service.sendMessage(client, sessionId, text);
    return finished.promise;
  };
  return { service, open, send, inputs, events, backend };
}

function orientationFixture() {
  const state = {
    clock: Date.parse("2031-03-09T07:59:00Z"),
    brain: true,
    tasks: false,
    version: 3,
    erasures: 0,
    excludedSources: ["archive"],
    rootMaxChars: 1234,
  };
  const read = vi.fn<NonNullable<TurnContextReads["ownerOrientation"]>["read"]>(
    async (request) => "private orientation " + request.query,
  );
  const reads: TurnContextReads = {
    ownerClock: () => state.clock,
    contextErasureGeneration: () => state.erasures,
    ownerOrientation: {
      read,
      dataVersion: () => state.version,
      settings: () => ({
        excludedSources: state.excludedSources,
        rootMaxChars: state.rootMaxChars,
      }),
    },
  };
  return { state, reads, read };
}

it("previews a neutral owner turn without a model, profile, page hint, receipts or retained fallback", async () => {
  const db = createFreshTestMemoryDatabase();
  try {
    const { state, reads, read } = orientationFixture();
    state.tasks = true;
    createOpenLoop(
      db,
      {
        id: "sample",
        title: "Check the glaze",
        description: "Only in the stored record",
        confidence: 1,
        importance: 0.8,
        createdByRun: "fixture",
        origin: "user",
        deadline: "2031-03-08",
      },
      state.clock,
    );
    const schedule = vi.fn(async () => []);
    const retained = vi.fn(async () => "retained");
    const profileSection = vi.fn(async () => "profile");
    const namedPagesNote = vi.fn(() => "pages");
    reads.ownerOrientation!.schedule = schedule;
    reads.ownerOrientation!.retained = retained;
    read.mockImplementation(async (request) =>
      KNOWLEDGE_CONTEXT_READS.knowledgeOwnerOrientation(db, request, new PreemptBuffer().share()),
    );
    const { service, inputs, events } = fixture(
      { ...reads, profileSection, namedPagesNote },
      true,
      () => state.brain,
      () => state.tasks,
    );
    const timeZone = "America/Los_Angeles";
    const preview = () => service.previewBrainContext(timeZone, new AbortController().signal);
    expect(await preview()).toEqual({
      status: "ready",
      asOf: state.clock,
      timeZone,
      date: "2031-03-08",
      today: [
        { when: "2031-03-08", status: "open, due", text: "Check the glaze", refs: ["loop:sample"] },
      ],
      week: [],
      timing: [],
      overview: null,
      directory: [],
    });
    expect(schedule).toHaveBeenCalledTimes(1);
    expect(read).toHaveBeenCalledWith(
      {
        query: "",
        tasks: true,
        now: state.clock,
        timeZone,
        rootMaxChars: state.rootMaxChars,
        excludedSources: ["archive"],
        schedule: [],
        preview: true,
      },
      expect.any(AbortSignal),
    );
    state.tasks = false;
    expect(await preview()).toEqual({ status: "empty" });
    state.tasks = true;
    state.excludedSources.push(OPEN_LOOP_SOURCE_ID);
    expect(await preview()).toEqual({ status: "empty" });
    state.brain = false;
    expect(await preview()).toEqual({ status: "disabled" });
    expect(
      await fixture(reads, false, () => true).service.previewBrainContext(
        timeZone,
        new AbortController().signal,
      ),
    ).toEqual({ status: "disabled" });
    expect(read).toHaveBeenCalledTimes(3);
    expect(retained).not.toHaveBeenCalled();
    expect(profileSection).not.toHaveBeenCalled();
    expect(namedPagesNote).not.toHaveBeenCalled();
    expect(inputs).toEqual([]);
    expect(events).toEqual([]);
  } finally {
    db.close();
  }
});

it.each(["day", "expiry", "erasure", "exclusion", "tasks", "Lab refresh", "error"] as const)(
  "withholds the entire pending preview after a change to %s",
  async (change) => {
    const { state, reads, read } = orientationFixture();
    const { service } = fixture(
      reads,
      true,
      () => state.brain,
      () => state.tasks,
    );
    const timeZone = "America/Los_Angeles";
    read.mockImplementation(async ({ now }) => {
      if (change === "error") throw new Error("private details");
      if (change === "day") state.clock += 120_000;
      if (change === "expiry") state.clock += 1;
      if (change === "erasure") state.erasures++;
      if (change === "exclusion") state.excludedSources.push("added");
      if (change === "tasks") state.tasks = true;
      if (change === "Lab refresh") await service.refreshLabFeatures();
      return {
        text: "private",
        highlights: "",
        candidates: [],
        validUntil: change === "expiry" ? now + 1 : undefined,
        preview: {
          asOf: now,
          timeZone,
          date: "2031-03-08",
          overview: { text: "private" },
          directory: [],
          today: [],
          week: [],
          timing: [],
        },
      };
    });
    expect(await service.previewBrainContext(timeZone, new AbortController().signal)).toEqual({
      status: "unavailable",
    });
    expect(read).toHaveBeenCalledTimes(1);
  },
);

it.each(["abort", "timeout"])(
  "stops an unresponsive schedule read on preview %s",
  async (reason) => {
    vi.useFakeTimers();
    const { reads, read } = orientationFixture();
    const started = Promise.withResolvers<AbortSignal>();
    reads.ownerOrientation!.schedule = async (_, signal) => {
      started.resolve(signal);
      return new Promise<never>(() => {});
    };
    const { service } = fixture(reads, true, () => true);
    const controller = new AbortController();
    const result = service.previewBrainContext("UTC", controller.signal);
    const signal = await started.promise;
    if (reason === "abort") controller.abort();
    else await vi.advanceTimersByTimeAsync(2_000);
    expect(await result).toEqual({ status: "unavailable" });
    expect(signal.aborted).toBe(true);
    expect(read).not.toHaveBeenCalled();
  },
);

it("returns one fresh preview after a queued reader and four overlapping commits", async () => {
  vi.useFakeTimers();
  const { reads, read, state } = orientationFixture();
  const { service, inputs } = fixture(reads, true, () => true);
  const schedule = vi.fn(async () => []);
  const readerSlot = Promise.withResolvers<void>();
  reads.ownerOrientation!.schedule = schedule;
  read.mockImplementation(async ({ now, timeZone }) => {
    const attempt = read.mock.calls.length;
    if (attempt === 1) await readerSlot.promise;
    if (attempt <= 4) state.version++;
    const text = attempt <= 4 ? "outdated" : "newest";
    return {
      text,
      highlights: "",
      candidates: [],
      preview: {
        asOf: now,
        timeZone,
        date: "2031-03-09",
        today: [],
        week: [],
        timing: [],
        overview: { text },
        directory: [],
      },
    };
  });
  // Keep the counter moving beyond chat's 128 ms quiet-window budget.
  for (let ms = 354; ms < 530; ms += 8) setTimeout(() => state.version++, ms);
  const preview = service.previewBrainContext("UTC", new AbortController().signal);
  await vi.advanceTimersByTimeAsync(350);
  expect(read).toHaveBeenCalledTimes(1);
  readerSlot.resolve();
  await vi.advanceTimersByTimeAsync(250);
  expect(await preview).toMatchObject({ status: "ready", overview: { text: "newest" } });
  expect(read).toHaveBeenCalledTimes(5);
  expect(schedule).toHaveBeenCalledTimes(1);
  expect(inputs).toEqual([]);
});

it.each(["busy", "erased", "aborted"] as const)(
  "never publishes a pending preview if the store is %s while settling",
  async (cause) => {
    vi.useFakeTimers();
    const { reads, read, state } = orientationFixture();
    const { service } = fixture(reads, true, () => true);
    const controller = new AbortController();
    read.mockImplementation(async () => {
      state.version++;
      return "racing";
    });
    const preview = service.previewBrainContext("UTC", controller.signal);
    await vi.advanceTimersByTimeAsync(4);
    if (cause === "erased") state.erasures++;
    if (cause === "aborted") controller.abort();
    await vi.advanceTimersByTimeAsync(2_001);
    expect(await preview).toEqual({ status: "unavailable" });
    expect(read).toHaveBeenCalledTimes(cause === "busy" ? 8 : 1);
  },
);

it("rechecks private context after a queued backend gains its slot, without another worker read", async () => {
  const { state, reads, read } = orientationFixture();
  const waiting = Promise.withResolvers<TurnInput>();
  const admitted = Promise.withResolvers<void>();
  const dispatched: unknown[] = [];
  const session = new AgentSession({
    sessionId: "queue",
    tools: [],
    systemPrompt: "stable",
    caller: owner,
    backend: {
      name: "queued",
      model: "fixture",
      async *runTurn(input) {
        const queued = { ...input };
        waiting.resolve(queued);
        await admitted.promise;
        dispatched.push(queued[dispatchContext]!.read());
        yield {
          type: "agent.message.end",
          payload: {
            sessionId: input.sessionId,
            messageId: input.messageId,
            stopReason: "end_turn",
          },
        };
      },
    },
  });
  const prepareContext = prepareTurnContext(
    { ...reads, profileSection: async () => "personal fact", namedPagesNote: () => "page hint" },
    owner,
    "inventory",
    () => true,
    "America/Los_Angeles",
  );
  const turn = session.send("inventory", { prepareContext, modelNote: "separate note" });
  const queued = await waiting.promise;
  state.erasures++;
  state.clock += 120_000;
  admitted.resolve();
  await turn.completion;
  expect(queued.systemPrompt).toContain("private orientation");
  expect(queued.userMessage).toContain("page hint");
  expect(JSON.stringify(queued)).not.toContain("dispatchContext");
  expect(read).toHaveBeenCalledTimes(1);
  expect(dispatched).toEqual([
    {
      systemPrompt: expect.stringContaining("March 9, 2031"),
      userMessage: "inventory\n\nseparate note",
      modelNote: "separate note",
    },
  ]);
  expect(JSON.stringify(dispatched)).not.toMatch(/private orientation|page hint|personal fact/);
  expect(session.historySnapshot()[0]?.parts).toEqual([{ kind: "text", text: "inventory" }]);
  await session.dispose();
});

it.each(["erasure", "brain", "tasks", "exclusion", "day"] as const)(
  "rejects a CLI start across a change to %s but tolerates unrelated writes",
  async (change) => {
    const { state, reads } = orientationFixture();
    const prepare = prepareTurnContext(
      reads,
      owner,
      "inventory",
      (feature) => (feature === "brain" ? state.brain : state.tasks),
      "America/Los_Angeles",
    )!;
    const context = await prepare(new AbortController().signal);
    reads.ownerOrientation!.dispatchStamp = () => "same source, page and task state";
    const allowed = context.guardStart!();
    state.version++;
    expect(allowed()).toBe(true);
    if (change === "erasure") state.erasures++;
    if (change === "brain") state.brain = false;
    if (change === "tasks") state.tasks = true;
    if (change === "exclusion") state.excludedSources.push("second");
    if (change === "day") state.clock += 120_000;
    expect(allowed()).toBe(false);
  },
);

it("reads the retained owner directory alone on each disabled turn, sharing the active erasure and generation fences", async () => {
  const { state, reads, read } = orientationFixture();
  state.brain = false;
  const retained = vi.fn<
    NonNullable<NonNullable<TurnContextReads["ownerOrientation"]>["retained"]>
  >(async () => "retained " + state.version);
  reads.ownerOrientation!.retained = retained;
  const prepare = prepareTurnContext(
    reads,
    owner,
    "inventory",
    (feature) => (feature === "brain" ? state.brain : state.tasks),
    "UTC",
  )!;
  const controller = new AbortController();
  const first = await prepare(controller.signal);
  expect(first.systemPromptSection).toContain("retained 3");
  expect(retained).toHaveBeenCalledWith(
    expect.objectContaining({ rootMaxChars: 1234 }),
    expect.any(AbortSignal),
  );
  state.version++;
  expect(first.systemPromptSection).not.toContain("retained");
  const next = await prepare(controller.signal);
  expect(next.systemPromptSection).toContain("retained 4");
  state.erasures++;
  expect(next.systemPromptSection).not.toContain("retained");
  const pending = await prepare(controller.signal);
  state.brain = true;
  expect(pending.systemPromptSection).not.toContain("retained");
  expect(read).not.toHaveBeenCalled();
  expect((await prepare(controller.signal)).systemPromptSection).toContain("private orientation");
  expect(read).toHaveBeenCalledTimes(1);
  state.brain = false;
  const blocked = Promise.withResolvers<string>();
  retained.mockImplementationOnce(() => blocked.promise);
  const stale = prepare(controller.signal);
  controller.abort();
  await expect(stale).rejects.toMatchObject({ name: "AbortError" });
  expect(retained.mock.calls.length).toBe(4);
  blocked.resolve("late");
});

it("uses the same owner clock for recall and the prompt across local midnight", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.parse("2026-01-18T11:00:00Z"));
  const { state, reads } = orientationFixture();
  const relatedOriginals = vi.fn<RelatedOriginals>(async () => []);
  const { open, send, inputs } = fixture(
    { ...reads, relatedOriginals },
    true,
    () => state.brain,
    () => state.tasks,
    true,
  );
  const sessionId = await open(owner, "America/Los_Angeles");
  const question = "What changed at the workshop?";
  for (const date of ["March 8, 2031", "March 9, 2031"]) {
    await send(sessionId, question);
    const turn = inputs.at(-1)!;
    expect(turn.systemPrompt).toContain(date);
    const recall = turn.tools.find((t) => t.name === "knowledge_recall")!;
    await recall.invoke(
      { question, survey: true },
      { sessionId, messageId: turn.messageId, caller: owner },
    );
    expect(relatedOriginals).toHaveBeenLastCalledWith(
      [],
      { question, at: state.clock },
      expect.any(AbortSignal),
    );
    state.clock += 60_000;
  }
});

it("refreshes one owner date and one private overview on a live resume across local midnight", async () => {
  const { state, reads, read } = orientationFixture();
  const { open, send, service, inputs, events } = fixture(
    { ...reads, profileSection: async () => "standing facts" },
    true,
    () => state.brain,
    () => state.tasks,
    true,
  );
  const id = await open(owner, "America/Los_Angeles");
  await send(id, "first");
  expect(read).toHaveBeenCalledWith(
    {
      now: state.clock,
      timeZone: "America/Los_Angeles",
      query: "first",
      tasks: false,
      excludedSources: ["archive"],
      rootMaxChars: 1234,
    },
    expect.any(AbortSignal),
  );
  state.clock += 120_000;
  state.tasks = true;
  await service.createSession(client, { resumeFromId: id, caller: owner });
  await send(id, "second");
  expect(read).toHaveBeenCalledTimes(2);
  expect(read.mock.calls[1]![0]).toMatchObject({ tasks: true, now: state.clock });
  for (const [index, turn] of inputs.entries()) {
    expect(turn.systemPrompt.match(/# Where and when the user is/g)).toHaveLength(1);
    expect(turn.systemPrompt).toContain(index ? "March 9, 2031" : "March 8, 2031");
    expect(turn.systemPrompt).toContain("standing facts");
    expect(turn.systemPrompt).toContain("private orientation " + turn.userMessage);
    expect(JSON.stringify(turn.history)).not.toContain("private orientation");
  }
  expect(JSON.stringify(events)).not.toContain("private orientation");
  expect(JSON.stringify(await service.listConversationMessages(id, { limit: 10 }))).not.toContain(
    "private orientation",
  );
});

it("reads no overview for other audiences, unattended openings, disabled knowledge or disabled Brain", async () => {
  const { state, reads, read } = orientationFixture();
  const { service, open, send } = fixture(reads, true, () => state.brain);
  await send(await open(), "missing");
  await send(await open({ kind: "integration", slug: "fixture" }), "integration");
  const watch = await service.createSession(client, { caller: owner, unattended: true });
  await send(watch.sessionId, "automatic opening");
  const disabled = fixture(reads, false, () => true);
  await disabled.send(await disabled.open(owner), "knowledge off");
  state.brain = false;
  const id = await open(owner);
  await send(id, "Brain off");
  expect(read).not.toHaveBeenCalled();
  state.brain = true;
  await service.refreshLabFeatures();
  await send(id, "Brain on");
  expect(read).toHaveBeenCalledTimes(1);
});

it.each(["erasure", "edit", "exclusion", "budget", "day", "brain", "tasks"] as const)(
  "withdraws the overview after a late change to %s, keeping independent context",
  async (change) => {
    const { state, reads } = orientationFixture();
    const prepare = prepareTurnContext(
      { ...reads, profileSection: async () => "profile" },
      owner,
      "question",
      (feature) => (feature === "brain" ? state.brain : state.tasks),
      "America/Los_Angeles",
    )!;
    const context = await prepare(new AbortController().signal);
    expect(context.systemPromptSection).toContain("private orientation");
    if (change === "erasure") state.erasures++;
    if (change === "edit") state.version++;
    if (change === "exclusion") state.excludedSources.push("private");
    if (change === "budget") state.rootMaxChars--;
    if (change === "day") state.clock += 120_000;
    if (change === "brain") state.brain = false;
    if (change === "tasks") state.tasks = true;
    const prompt = context.systemPromptSection!;
    expect(prompt).not.toContain("private orientation");
    expect(prompt.includes("profile")).toBe(change !== "erasure");
    expect(prompt).toContain(change === "day" ? "March 9, 2031" : "March 8, 2031");
  },
);

it("retries a short burst of concurrent edits within the original deadline, then omits a moving snapshot", async () => {
  const { reads, read, state } = orientationFixture();
  const { open, send, inputs } = fixture(reads, true, () => true);
  const id = await open(owner);
  const changed = async () => {
    state.version++;
    return "stale overview";
  };
  const schedule = vi.fn(async () => {
    state.version++;
    return [];
  });
  reads.ownerOrientation!.schedule = schedule;
  read
    .mockImplementationOnce(changed)
    .mockImplementationOnce(changed)
    .mockImplementationOnce(changed);
  await send(id, "fresh");
  expect(schedule).toHaveBeenCalledTimes(1);
  expect(read).toHaveBeenCalledTimes(4);
  expect(inputs[0]!.systemPrompt).toContain("private orientation fresh");
  read.mockImplementation(changed);
  await send(id, "moving");
  expect(read).toHaveBeenCalledTimes(8);
  expect(schedule).toHaveBeenCalledTimes(2);
  expect(inputs[1]!.systemPrompt).not.toContain("overview");
  expect(inputs[1]!.systemPrompt).toContain("# Where and when");
});

it("waits out a burst after the first interrupted overview read, before selecting any highlights", async () => {
  vi.useFakeTimers();
  const { state, reads, read } = orientationFixture();
  const schedule = vi.fn(() => Promise.resolve([]));
  reads.ownerOrientation!.schedule = schedule;
  reads.ownerOrientation!.dispatchStamp = () => String(state.version);
  read.mockImplementationOnce(() => {
    state.version++;
    return Promise.resolve("two bookings");
  });
  // A rapid second read could finish between writes. If it selects that
  // transient version, a subsequent write withdraws the whole view.
  read.mockResolvedValue("two bookings");
  for (const ms of [3, 9]) setTimeout(() => state.version++, ms);
  setTimeout(() => {
    state.version++;
    read.mockResolvedValue("one remaining appointment");
  }, 15);
  const pending = prepareTurnContext(reads, owner, "agenda", () => true, "UTC")!(
    new AbortController().signal,
  );
  await vi.advanceTimersByTimeAsync(16);
  expect(read).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(16);
  const context = await pending;
  const guard = context.guardStart!();
  const prompt = guard.readSections!().systemPromptSection;
  expect(prompt).toContain("one remaining appointment");
  expect(prompt).not.toContain("two bookings");
  expect(guard()).toBe(true);
  expect(read).toHaveBeenCalledTimes(2);
  expect(schedule).toHaveBeenCalledTimes(1);
});

it("lets a burst of usage writes settle before spending another dispatch read", async () => {
  vi.useFakeTimers();
  const { state, reads, read } = orientationFixture();
  const context = await prepareTurnContext(reads, owner, "turn", () => true, "UTC")!(
    new AbortController().signal,
  );
  state.version++;
  const start = Date.now();
  read.mockImplementation(async () => {
    if (Date.now() - start < 20) state.version++;
    return "private orientation turn";
  });
  // The first worker read collides. Only the cheap counter needs to
  // observe the remaining writes before a second read can succeed.
  for (const ms of [4, 10, 16])
    setTimeout(() => {
      state.version++;
    }, ms);
  const pending = context.refresh!();
  await vi.advanceTimersByTimeAsync(60);
  await pending;
  expect(context.systemPromptSection).toContain("private orientation turn");
  expect(read).toHaveBeenCalledTimes(3); // Admission and two refresh reads.
});

it.each(["edit", "opt-out", "cancel", "moving", "invalid"] as const)(
  "never reintroduces private orientation if the retry window closes through %s",
  async (change) => {
    vi.useFakeTimers();
    const { state, reads, read } = orientationFixture();
    const turn = new AbortController();
    const context = await prepareTurnContext(reads, owner, "turn", () => state.brain, "UTC")!(
      turn.signal,
    );
    state.version++;
    const start = Date.now();
    read.mockImplementation(async () => {
      if (change === "moving" || Date.now() === start) state.version++;
      return change === "edit" && Date.now() > start
        ? "new private text"
        : "private orientation turn";
    });
    const pending = context.refresh!();
    await vi.advanceTimersByTimeAsync(1);
    expect(context.systemPromptSection).not.toContain("private");
    if (change === "cancel") turn.abort();
    if (change === "opt-out") state.brain = false;
    if (change === "invalid") state.version = -2;
    await vi.advanceTimersByTimeAsync(120);
    await pending;
    state.brain = true;
    state.version++;
    const count = read.mock.calls.length;
    await context.refresh!();
    expect(context.systemPromptSection).not.toContain("private");
    expect(read).toHaveBeenCalledTimes(count);
    expect(count).toBe(change === "moving" ? 5 : change === "edit" ? 3 : 2);
  },
);

it("saves the last full reads while the background writer keeps committing", async () => {
  vi.useFakeTimers();
  const { state, reads, read } = orientationFixture();
  const context = await prepareTurnContext(reads, owner, "turn", () => true, "UTC")!(
    new AbortController().signal,
  );
  state.version++;
  const start = Date.now();
  read.mockImplementation(async () => {
    if (Date.now() - start < 104) state.version++;
    return "private orientation turn";
  });
  const pending = context.refresh!();
  for (let i = 0; i < 14; i++) {
    await vi.advanceTimersByTimeAsync(7);
    state.version++;
  }
  await vi.advanceTimersByTimeAsync(32);
  await pending;
  expect(context.systemPromptSection).toContain("private orientation turn");
  expect(read).toHaveBeenCalledTimes(3);
});

it("reserves the last read across two writes spaced farther apart than one sample", async () => {
  vi.useFakeTimers();
  const { state, reads, read } = orientationFixture();
  const context = await prepareTurnContext(reads, owner, "turn", () => true, "UTC")!(
    new AbortController().signal,
  );
  state.version++;
  // The first three reads collide. One quiet interval would spend the
  // fourth on another queued edit while most of the budget remains.
  const collide = async () => {
    state.version++;
    return "private orientation turn";
  };
  read
    .mockImplementationOnce(collide)
    .mockImplementationOnce(collide)
    .mockImplementationOnce(collide);
  const pending = context.refresh!();
  await vi.advanceTimersByTimeAsync(18);
  expect(read).toHaveBeenCalledTimes(4); // Initial view and three collisions.
  state.version++;
  await vi.advanceTimersByTimeAsync(32);
  await pending;
  expect(read).toHaveBeenCalledTimes(5);
  expect(context.systemPromptSection).toContain("private orientation turn");
});

it("never repeats the contested read when no two stamps agree", async () => {
  vi.useFakeTimers();
  const { state, reads, read } = orientationFixture();
  const context = await prepareTurnContext(reads, owner, "turn", () => true, "UTC")!(
    new AbortController().signal,
  );
  state.version++;
  read.mockImplementation(async () => {
    state.version++;
    return "private orientation turn";
  });
  const pending = context.refresh!();
  const writer = setInterval(() => {
    state.version++;
  }, 4);
  await vi.advanceTimersByTimeAsync(140);
  clearInterval(writer);
  await pending;
  await context.refresh!();
  expect(context.systemPromptSection).not.toContain("private orientation turn");
  expect(read).toHaveBeenCalledTimes(2); // Admission and the contested read.
});

it("uses the original context deadline on retry and cancels a late worker", async () => {
  vi.useFakeTimers();
  const { reads, read, state } = orientationFixture();
  const { open, send, inputs } = fixture(
    { ...reads, profileSection: async () => "timely facts" },
    true,
    () => true,
  );
  const gate = Promise.withResolvers<string>();
  read
    .mockImplementationOnce(() => gate.promise)
    .mockImplementationOnce(() => new Promise(() => {}));
  const pending = send(await open(owner), "today");
  await vi.advanceTimersByTimeAsync(180);
  state.version++;
  gate.resolve("stale overview");
  await vi.advanceTimersByTimeAsync(20);
  expect(read).toHaveBeenCalledTimes(2);
  expect(read.mock.calls[1]![1].aborted).toBe(true);
  await pending;
  expect(inputs[0]!.systemPrompt).toContain("timely facts");
  expect(inputs[0]!.systemPrompt).not.toContain("stale overview");
});

it.each(["cold", "busy", "late", "erased", "changed settings", "next day", "empty"] as const)(
  "can establish a first view at dispatch only for an interrupted read (%s)",
  async (reason) => {
    vi.useFakeTimers();
    const { reads, read, state } = orientationFixture();
    const schedule = vi.fn(async () => []);
    reads.ownerOrientation!.schedule = schedule;
    const old = Promise.withResolvers<string>();
    if (reason === "busy") {
      for (let i = 0; i < 4; i++)
        read.mockImplementationOnce(async () => {
          state.version++;
          return "unsettled";
        });
    } else if (reason === "empty") read.mockResolvedValueOnce("");
    else read.mockImplementationOnce(() => old.promise);
    const excerpts = vi.fn(() => undefined);
    const pending = prepareTurnContext(reads, owner, "draft", () => true, "UTC", {
      prepare: undefined,
      excerpts,
      observe: () => {},
    })!(new AbortController().signal, { sessionId: "cold", messageId: "first" });
    await vi.advanceTimersByTimeAsync(201);
    const context = await pending;
    expect(context.systemPromptSection).not.toMatch(/private|unsettled/);
    old.resolve("stale");
    if (reason === "late") read.mockImplementationOnce(() => new Promise(() => {}));
    if (reason === "erased") state.erasures++;
    if (reason === "changed settings") state.excludedSources.push("other");
    if (reason === "next day") state.clock += 86_400_000;
    const check = context.refresh?.();
    await vi.advanceTimersByTimeAsync(201);
    await check;
    const recover = reason === "cold" || reason === "busy";
    expect(context.systemPromptSection?.includes("private orientation draft")).toBe(recover);
    expect(context.systemPromptSection).not.toMatch(/stale|unsettled/);
    expect(context.sourcePassages).toBeUndefined();
    // Cold recovery can restore a hint, never the right to open an original.
    if (reason === "cold") expect(excerpts).not.toHaveBeenCalled();
    expect(schedule).toHaveBeenCalledTimes(1);
    await context.refresh?.();
    expect(read).toHaveBeenCalledTimes(
      reason === "busy" ? 5 : recover || reason === "late" ? 2 : 1,
    );
    if (reason === "late") expect(read.mock.calls[1]![1].aborted).toBe(true);
  },
);

it.each(["page", "profile"] as const)(
  "ties inherited permission to the %s the provider actually received",
  async (part) => {
    const { state, reads } = orientationFixture();
    let visible = true;
    reads.contextDispatchStamp = () => (visible ? String(state.version) : undefined);
    if (part === "page")
      reads.namedPagesNote = () => (state.version === 3 ? "owner page" : "changed");
    else reads.profileSection = async () => (state.version === 3 ? "owner profile" : "changed");
    const context = await prepareTurnContext(reads, owner, "question", () => true, "UTC")!(
      new AbortController().signal,
    );
    const bind = () => {
      const guard = context.guardStart!();
      const fields = guard.readSections!();
      return { value: fields.systemPromptSection + fields.modelNote, inherited: guard.inherit!() };
    };
    visible = false;
    const absent = bind();
    visible = true;
    const sent = bind();
    expect(absent.value).not.toContain("owner " + part);
    expect(sent.value).toContain("owner " + part);
    expect(sent.inherited()).toBe(true);
    state.version++;
    await context.confirmInherited!();
    expect(sent.inherited()).toBe(false);
    expect(absent.inherited()).toBe(true);
    state.erasures++;
    expect(absent.inherited()).toBe(false);
  },
);

it.each([0, 210])(
  "never extends a stalled profile for an empty recovery taking %i ms",
  async (delay) => {
    vi.useFakeTimers();
    const { reads, read, state } = orientationFixture();
    reads.contextDispatchStamp = () => String(state.version);
    const slow = Promise.withResolvers<string>();
    reads.profileSection = vi
      .fn()
      .mockResolvedValueOnce("personal fact")
      .mockReturnValue(slow.promise);
    read
      .mockImplementationOnce(() => new Promise<never>(() => {}))
      .mockImplementationOnce(
        async () => new Promise<string>((resolve) => setTimeout(() => resolve(""), delay)),
      );
    const pending = prepareTurnContext(reads, owner, "draft", () => true, "UTC")!(
      new AbortController().signal,
      { sessionId: "room", messageId: "first" },
    );
    await vi.advanceTimersByTimeAsync(200);
    const context = await pending;
    state.version++;
    const finished = vi.fn();
    const refreshed = context.refresh!().then(finished);
    await vi.advanceTimersByTimeAsync(199);
    expect(read).toHaveBeenCalledTimes(2);
    expect(finished).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(Math.max(delay, 200) - 199);
    expect(finished).toHaveBeenCalledOnce();
    slow.resolve("personal fact");
    await refreshed;
    expect(context.systemPromptSection).not.toContain("personal fact");
  },
);

it.each([
  "ordinary",
  "interrupted",
  "cold collision",
  "during recovery",
  "unreadable",
  "late",
  "revoked",
] as const)("allows a longer first selection only after a proven collision (%s)", async (phase) => {
  vi.useFakeTimers();
  const { reads, read, state } = orientationFixture();
  const cold = phase === "cold collision" || phase === "during recovery" || phase === "unreadable";
  if (phase !== "ordinary" && !cold)
    read.mockImplementationOnce(async () => {
      state.version++;
      return "obsolete";
    });
  const first = Promise.withResolvers<string>();
  const next = Promise.withResolvers<string>();
  read.mockImplementationOnce(() => first.promise).mockImplementationOnce(() => next.promise);
  const pending = prepareTurnContext(reads, owner, "turn", () => true, "UTC")!(
    new AbortController().signal,
    { sessionId: "room", messageId: "first" },
  );
  await vi.advanceTimersByTimeAsync(160);
  if (phase === "cold collision") state.version++;
  await vi.advanceTimersByTimeAsync(40);
  const context = await pending;
  const refresh = context.refresh!();
  await vi.advanceTimersByTimeAsync(160);
  if (phase === "during recovery") state.version++;
  if (phase === "unreadable")
    reads.ownerOrientation!.dataVersion = () => {
      throw Error("unavailable");
    };
  await vi.advanceTimersByTimeAsync(40);
  expect(read.mock.calls.at(-1)![1].aborted).toBe(phase === "ordinary" || phase === "unreadable");
  if (phase === "revoked") state.erasures++;
  if (phase === "late") await vi.advanceTimersByTimeAsync(200);
  else await vi.advanceTimersByTimeAsync(60);
  first.resolve("canceled");
  if (phase === "during recovery") {
    next.resolve("racing");
    read.mockResolvedValueOnce("checked");
    await vi.advanceTimersByTimeAsync(16);
  } else next.resolve("checked");
  await refresh;
  expect(context.systemPromptSection).not.toMatch(/obsolete|canceled|racing/);
  expect(context.systemPromptSection?.includes("checked")).toBe(
    (cold && phase !== "unreadable") || phase === "interrupted",
  );
  const count = read.mock.calls.length;
  expect(count).toBe((cold && phase !== "during recovery") || phase === "ordinary" ? 2 : 3);
  await context.refresh!();
  expect(read).toHaveBeenCalledTimes(count);
});

it("injects the overview for spoken turns only, with the standing clock on opening", async () => {
  const { reads, read } = orientationFixture();
  const { service, backend, inputs } = fixture(reads, true, () => true);
  const voice = await service.openRealtimeSession(client, { timeZone: "America/Los_Angeles" });
  try {
    expect(voice.context.systemPrompt).toContain("March 8, 2031");
    expect(read).not.toHaveBeenCalled();
    await voice.run("after lunch", backend, new AbortController().signal);
    expect(inputs[0]!.systemPrompt).toContain("private orientation after lunch");
    expect(read.mock.calls[0]![0].timeZone).toBe("America/Los_Angeles");
  } finally {
    await voice.close();
  }
});

it.each([true, false])(
  "expires a live voice manifest when Brain changes and reopens with matching recall and orientation (initially %s)",
  async (enabled) => {
    const { reads, state } = orientationFixture();
    state.brain = enabled;
    const { service, backend, inputs } = fixture(
      reads,
      true,
      () => state.brain,
      () => state.tasks,
      true,
    );
    const voice = await service.openRealtimeSession(client, {});
    expect(voice.context.tools.some((tool) => tool.name === "knowledge_recall")).toBe(enabled);
    await service.refreshLabFeatures();
    expect(voice.expired.aborted).toBe(false);
    state.brain = !enabled;
    await service.refreshLabFeatures();
    expect(voice.expired.aborted).toBe(true);
    await expect(voice.run("late", backend, new AbortController().signal)).rejects.toMatchObject({
      code: "session_busy",
    });
    const fresh = await service.openRealtimeSession(client, { conversationId: voice.sessionId });
    try {
      expect(fresh.context.tools.some((tool) => tool.name === "knowledge_recall")).toBe(!enabled);
      expect(fresh.context.systemPrompt.includes("knowledge_recall")).toBe(!enabled);
      await fresh.run("new question", backend, new AbortController().signal);
      expect(inputs).toHaveLength(1);
      expect(inputs[0]!.systemPrompt.includes("private orientation new question")).toBe(!enabled);
    } finally {
      await fresh.close();
    }
  },
);

it("covers the final owner tool catalog, including tools installed after the builtins, with transcript cards", async () => {
  const { open, send, inputs } = fixture(
    {},
    true,
    () => true,
    () => true,
    true,
  );
  await send(await open(owner), "Which opening?");
  const { tools } = inputs.at(-1)!;
  for (const { name } of tools) {
    // Clarification is a choice control with its own presentation.
    if (name !== "ask_clarification") expect(AGENT_TOOL_CARDS[name], name).toBeDefined();
  }
  expect(tools.some(({ name }) => name === "knowledge_recall")).toBe(true);
  expect(AGENT_TOOL_CARDS.knowledge_recall).toMatchObject({
    presentation: "ephemeral",
    icon: "brain",
    scrollsContent: true,
  });
});

it("keeps the owner recall prompt and registry together across refresh, profile swap and voice attachment", async () => {
  let enabled = true;
  const { service, open, send, inputs } = fixture(
    {},
    true,
    () => enabled,
    () => false,
    true,
  );
  for (const caller of [owner, { kind: "integration" as const, slug: "fixture" }, undefined]) {
    const id = await open(caller);
    const check = async (allowed: boolean, interactive = true) => {
      await send(id, "Which opening?");
      const turn = inputs.at(-1)!;
      expect(turn.systemPrompt.includes("knowledge_recall")).toBe(allowed);
      expect(turn.tools.some((tool) => tool.name === "knowledge_recall")).toBe(allowed);
      const citations = turn.tools.find((t) => t.name === "annotate_many");
      expect(citations?.description.includes("Open originals") ?? false).toBe(
        allowed && interactive,
      );
      expect(!!citations?.canFinishWithCitations).toBe(allowed && interactive);
      expect(turn.caller).toEqual(caller);
    };
    await check(caller === owner);
    enabled = false;
    await service.refreshLabFeatures();
    await check(false);
    enabled = true;
    await service.refreshLabFeatures();
    await service.createSession(client, { resumeFromId: id, caller, profile: "voice" });
    await check(caller === owner, false);
    if (caller !== owner) {
      const forbidden = { code: "forbidden" };
      await expect(service.openVoiceSession(client, { conversationId: id })).rejects.toMatchObject(
        forbidden,
      );
      await expect(
        service.openRealtimeSession(client, { conversationId: id }),
      ).rejects.toMatchObject(forbidden);
      await check(false);
    }
  }
});

it("keeps owner facts separate from page notes and refreshes them without Brain or Tasks", async () => {
  const profileSection = vi.fn(async (message: string) =>
    message === "first" ? "private-a" : "private-b",
  );
  const namedPagesNote = vi.fn(() => "open the named page");
  const { open, send, inputs, events, service } = fixture(
    { profileSection, namedPagesNote },
    false,
  );
  const id = await open(owner);
  await send(id, "first");
  await send(id, "second");
  expect(inputs.map((turn) => turn.systemPrompt)).toEqual([
    "fixed\n\nprivate-a",
    "fixed\n\nprivate-b",
  ]);
  expect(inputs.map((turn) => turn.userMessage)).toEqual(["first", "second"]);
  expect(namedPagesNote).not.toHaveBeenCalled();
  expect(JSON.stringify(events)).not.toContain("private-");
  expect(JSON.stringify(inputs[1]!.history)).not.toContain("private-");
  expect(JSON.stringify(await service.listConversationMessages(id, { limit: 10 }))).not.toContain(
    "private-",
  );
});

it("withholds the owner profile from missing and integration callers while retaining exact page hints", async () => {
  const profileSection = vi.fn(async () => "owner only");
  const namedPagesNote = vi.fn(() => "exact page");
  const { open, send, inputs } = fixture({ profileSection, namedPagesNote });
  for (const caller of [undefined, { kind: "integration" as const, slug: "fixture" }]) {
    await send(await open(caller), "which page?");
  }
  expect(profileSection).not.toHaveBeenCalled();
  expect(namedPagesNote.mock.calls).toEqual([
    ["which page?", false, expect.any(AbortSignal)],
    ["which page?", false, expect.any(AbortSignal)],
  ]);
  for (const input of inputs) {
    expect(input.systemPrompt).toBe("fixed");
    expect(input.userMessage).toBe("which page?\n\nexact page");
  }
});

it("accepts a prompt and page hint together, limits the profile query and drops a failing profile", async () => {
  const profileSection = vi.fn(async (message: string) => {
    if (message === "retry") throw Error("unavailable private evidence");
    return "owner context";
  });
  const namedPagesNote = vi.fn(() => "named hint");
  const { open, send, inputs, events } = fixture({ profileSection, namedPagesNote });
  const id = await open(owner);
  const query = "x".repeat(9000);
  await send(id, query);
  await send(id, "retry");
  expect(profileSection.mock.calls[0]![0]).toHaveLength(4096);
  expect(namedPagesNote).toHaveBeenCalledWith("retry", false, expect.any(AbortSignal));
  expect(inputs[0]).toMatchObject({
    systemPrompt: "fixed\n\nowner context",
    userMessage: query + "\n\nnamed hint",
  });
  expect(inputs[1]).toMatchObject({ systemPrompt: "fixed", userMessage: "retry\n\nnamed hint" });
  expect(JSON.stringify(events)).not.toContain("unavailable private evidence");
});

it("caps the entire wait at 200 ms, retains fast hints and never reuses a late result", async () => {
  vi.useFakeTimers();
  const gate = Promise.withResolvers<string>();
  const profileSection = vi.fn(async (_query: string, _signal: AbortSignal) => gate.promise);
  const namedPagesNote = vi.fn(() => "named hint");
  const { open, send, inputs } = fixture({ profileSection, namedPagesNote });
  const id = await open(owner);
  const first = send(id, "first turn");
  expect(profileSection).toHaveBeenCalledTimes(1);
  expect(namedPagesNote).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(199);
  expect(inputs).toHaveLength(0);
  await vi.advanceTimersByTimeAsync(1);
  expect(inputs).toHaveLength(1);
  await first;
  expect(profileSection.mock.calls[0]![1].aborted).toBe(true);
  expect(inputs[0]).toMatchObject({ systemPrompt: "fixed", modelNote: "named hint" });
  gate.resolve("late result");
  profileSection.mockResolvedValueOnce("fresh result");
  await send(id, "next turn");
  expect(inputs[1]?.systemPrompt).toBe("fixed\n\nfresh result");
});

it("cancels both pending reads without waiting for a timer or sending to the backend", async () => {
  vi.useFakeTimers();
  const gate = Promise.withResolvers<string>();
  const profileSection = vi.fn(async (_query: string, _signal: AbortSignal) => gate.promise);
  const namedPagesNote = vi.fn(
    (_query: string, _suggest: boolean, _signal: AbortSignal) => gate.promise,
  );
  const { service, open, send, inputs } = fixture({
    profileSection,
    namedPagesNote,
  });
  const id = await open(owner);
  const pending = send(id, "canceled");
  service.cancelSession(client, id);
  expect(profileSection.mock.calls[0]![1].aborted).toBe(true);
  expect(namedPagesNote.mock.calls[0]![2]).toBe(profileSection.mock.calls[0]![1]);
  await pending;
  gate.resolve("late result");
  await vi.advanceTimersByTimeAsync(250);
  expect(inputs).toHaveLength(0);
});

it("keeps a timely profile when its page hint misses the shared deadline", async () => {
  vi.useFakeTimers();
  const gate = Promise.withResolvers<string>();
  const namedPagesNote = vi.fn(
    (_query: string, _suggest: boolean, _signal: AbortSignal) => gate.promise,
  );
  const { open, send, inputs } = fixture({
    profileSection: async () => "timely",
    namedPagesNote,
  });
  const pending = send(await open(owner), "question");
  await vi.advanceTimersByTimeAsync(200);
  expect(inputs).toHaveLength(1);
  expect(namedPagesNote.mock.calls[0]![2].aborted).toBe(true);
  await pending;
  gate.resolve("late hint");
  expect(inputs[0]).toMatchObject({ systemPrompt: "fixed\n\ntimely", userMessage: "question" });
});

it("uses a standing profile to open voice and a fresh profile for the spoken question", async () => {
  const { service, inputs, backend } = fixture({
    profileSection: async (text) => (text ? "focused" : "standing"),
  });
  const lease = await service.openRealtimeSession(client, {});
  try {
    expect(lease.context.systemPrompt).toBe("fixed\n\nstanding");
    await lease.run("How about the show?", backend, new AbortController().signal);
    expect(inputs[0]?.systemPrompt).toBe("fixed\n\nfocused");
  } finally {
    await lease.close();
  }
});

it("withdraws an optional page suggestion when Brain goes off while the standing profile is pending", async () => {
  let enabled = true;
  const gate = Promise.withResolvers<string>();
  const namedPagesNote = vi.fn((_msg: string, suggest: boolean) =>
    suggest ? "inferred page" : "explicit name",
  );
  const { open, send, inputs } = fixture(
    { namedPagesNote, profileSection: () => gate.promise },
    true,
    () => enabled,
  );
  const id = await open(owner);
  const pending = send(id, "opening date");
  await Promise.resolve();
  expect(namedPagesNote).toHaveBeenCalledWith("opening date", true, expect.any(AbortSignal));
  enabled = false;
  gate.resolve("standing profile");
  await pending;
  expect(inputs[0]).toMatchObject({
    userMessage: "opening date",
    systemPrompt: "fixed\n\nstanding profile",
  });
  await send(id, "by name");
  expect(inputs[1]?.userMessage).toBe("by name\n\nexplicit name");
});

it.each(["profile", "pages"] as const)(
  "drops both optional sections when a source is removed while %s is still loading",
  async (waiting) => {
    const db = new Database(":memory:");
    try {
      db.exec(`CREATE TABLE documents(id TEXT PRIMARY KEY,source_id TEXT);
        CREATE TABLE removed_sources(id TEXT PRIMARY KEY);
        INSERT INTO documents VALUES('original','archive');`);
      createDecisionPayloadTables(db);
      const gate = Promise.withResolvers<void>();
      const { open, send, inputs } = fixture(
        {
          contextErasureGeneration: prepareDecisionPayloadErasureReader(db),
          profileSection: async () => {
            if (waiting === "profile") await gate.promise;
            return "withdrawn profile";
          },
          namedPagesNote: async () => {
            if (waiting === "pages") await gate.promise;
            return "withdrawn title";
          },
        },
        true,
        () => true,
      );
      const id = await open(owner);
      const pending = send(id, "opening date");
      expect(inputs).toHaveLength(0);
      db.exec("INSERT INTO removed_sources VALUES('archive')");
      // Restoring access does not make the earlier snapshot current again.
      if (waiting === "profile") db.exec("DELETE FROM removed_sources WHERE id='archive'");
      gate.resolve();
      await pending;
      expect(inputs[0]).toMatchObject({ systemPrompt: "fixed", userMessage: "opening date" });
      expect(inputs[0]?.modelNote).toBeUndefined();
    } finally {
      db.close();
    }
  },
);

it("checks the privacy generation when the model consumes context after a separate pending note", async () => {
  let generation = 1;
  const ready = Promise.withResolvers<void>();
  const note = Promise.withResolvers<string>();
  const { backend, inputs } = fixture({});
  const session = new AgentSession({
    sessionId: "screen",
    backend,
    tools: [],
    systemPrompt: "fixed",
  });
  const prepare = prepareTurnContext(
    {
      contextErasureGeneration: () => generation,
      profileSection: async () => "withdrawn profile",
      namedPagesNote: () => "withdrawn title",
    },
    owner,
    "question",
  )!;
  const turn = session.send("question", {
    modelNote: note.promise,
    prepareContext: async (signal) => {
      const context = await prepare(signal);
      ready.resolve();
      return context;
    },
  });
  await ready.promise;
  generation++;
  note.resolve("separate note");
  await turn.completion;
  expect(inputs[0]).toMatchObject({
    systemPrompt: "fixed",
    userMessage: "question\n\nseparate note",
    modelNote: "separate note",
  });
});

it("cancels the standing profile read if the voice tool manifest expires during setup", async () => {
  let brain = false;
  const started = Promise.withResolvers<AbortSignal>();
  const profile = Promise.withResolvers<string>();
  const { service } = fixture(
    {
      profileSection: (_, signal) => {
        started.resolve(signal);
        return profile.promise;
      },
    },
    true,
    () => brain,
  );
  const opening = service.openRealtimeSession(client, {});
  const signal = await started.promise;
  brain = true;
  await service.refreshLabFeatures();
  await expect(opening).rejects.toMatchObject({ code: "session_expired" });
  expect(signal.aborted).toBe(true);
  profile.resolve("late profile");
});

it("opens voice without the standing profile if the underlying evidence is erased during setup", async () => {
  let generation = 1;
  const started = Promise.withResolvers<void>();
  const profile = Promise.withResolvers<string>();
  const { service } = fixture({
    contextErasureGeneration: () => generation,
    profileSection: () => {
      started.resolve();
      return profile.promise;
    },
  });
  const opening = service.openRealtimeSession(client, {});
  await started.promise;
  generation++;
  profile.resolve("withdrawn profile");
  const lease = await opening;
  try {
    expect(lease.context.systemPrompt).toBe("fixed");
  } finally {
    await lease.close();
  }
});

it("completes the turn without optional context when its privacy state can no longer be read", async () => {
  let readable = true;
  const { open, send, inputs } = fixture({
    contextErasureGeneration: () => {
      if (!readable) throw Error("private reason");
      return 1;
    },
    profileSection: async () => "private profile",
    namedPagesNote: () => {
      readable = false;
      return "private title";
    },
  });
  const id = await open(owner);
  await send(id, "first");
  await send(id, "second");
  expect(inputs.map(({ systemPrompt, userMessage }) => [systemPrompt, userMessage])).toEqual([
    ["fixed", "first"],
    ["fixed", "second"],
  ]);
});

it("latches an unreadable erasure stamp before a discarded binding can retry", async () => {
  const { reads } = orientationFixture();
  let readable = true;
  reads.contextErasureGeneration = () => (readable ? 1 : -1);
  const prepare = prepareTurnContext(reads, owner, "draft", () => true, "UTC")!;
  const context = await prepare(new AbortController().signal);
  await context.refresh!();
  expect(context.systemPromptSection).toContain("private orientation");
  readable = false;
  const discarded = context.guardStart!();
  readable = true;
  await discarded.retryBinding?.();
  expect(discarded()).toBe(false);
  const next = context.guardStart!();
  expect(next()).toBe(true);
  expect(context.systemPromptSection).not.toContain("private orientation");
});

it("admits only the bare prompt when the erasure reader breaks during queueing", async () => {
  const { reads } = orientationFixture();
  let readable = true;
  const prepare = prepareTurnContext(
    {
      ...reads,
      namedPagesNote: () => "page note",
      profileSection: async () => "personal fact",
      contextErasureGeneration() {
        if (!readable) throw Error("unavailable");
        return 1;
      },
    },
    owner,
    "inventory",
    () => true,
    "UTC",
  )!;
  const context = await prepare(new AbortController().signal);
  const previous = context.guardStart!();
  expect(context.systemPromptSection).toContain("personal fact");
  expect(context.modelNote).toBe("page note");
  // A failed stamp after binding invalidates the original prompt. A new
  // admission can still proceed with just the public date and user message.
  readable = false;
  expect(previous()).toBe(false);
  const bare = context.guardStart!();
  expect(context.systemPromptSection).not.toMatch(/personal fact|private orientation/);
  expect(context.modelNote).toBe("");
  expect(bare()).toBe(true);
  readable = true;
  expect(previous()).toBe(false);
  expect(context.systemPromptSection).not.toMatch(/personal fact|private orientation/);
  expect(context.modelNote).toBe("");
});

it("discards a page note prepared under different task visibility while retaining the independent profile", async () => {
  let tasks = true;
  const gate = Promise.withResolvers<string>();
  const { open, send, inputs } = fixture(
    {
      namedPagesNote: () => "old task context",
      profileSection: () => gate.promise,
    },
    true,
    () => true,
    () => tasks,
  );
  const pending = send(await open(owner), "question");
  tasks = false;
  gate.resolve("standing profile");
  await pending;
  expect(inputs[0]).toMatchObject({
    systemPrompt: "fixed\n\nstanding profile",
    userMessage: "question",
  });
  expect(inputs[0]?.modelNote).toBeUndefined();
});

it.each(["unchanged", "task edit", "new erasure", "concurrent", "exclusion", "error"] as const)(
  "keeps identical orientation over tool rounds and permanently withdraws a changed section (%s)",
  async (mutation) => {
    const { state, reads, read } = orientationFixture();
    const controller = new AbortController();
    const context = await prepareTurnContext(reads, owner, "turn", () => true, "UTC")!(
      controller.signal,
    );
    expect(context.systemPromptSection).toContain("private orientation turn");
    await context.refresh?.();
    expect(read).toHaveBeenCalledTimes(1);
    state.version++;
    expect(context.systemPromptSection).not.toContain("private orientation");
    read.mockImplementationOnce(async () => {
      if (mutation === "task edit") return "withdrawn text";
      if (mutation === "new erasure") state.erasures++;
      if (mutation === "concurrent") state.version++;
      if (mutation === "exclusion") state.excludedSources.push("archive-2");
      if (mutation === "error") throw Error("suppressed");
      return "private orientation turn";
    });
    await context.refresh!();
    const unchanged = mutation === "unchanged" || mutation === "concurrent";
    expect(context.systemPromptSection?.includes("private orientation turn")).toBe(unchanged);
    expect(context.systemPromptSection).not.toContain("withdrawn text");
    state.version++;
    await context.refresh!();
    expect(context.systemPromptSection?.includes("private orientation turn")).toBe(unchanged);
    expect(read).toHaveBeenCalledTimes(mutation === "concurrent" ? 4 : unchanged ? 3 : 2);
  },
);

it("expires the original authorization without a write or a change of day", async () => {
  const { state, reads, read } = orientationFixture();
  const validUntil = state.clock + 35_000;
  read.mockResolvedValue({
    text: "studio packet",
    highlights: "",
    candidates: [],
    validUntil,
  });
  const context = await prepareTurnContext(reads, owner, "turn", () => true, "UTC")!(
    new AbortController().signal,
  );
  state.clock = validUntil - 1;
  expect(context.systemPromptSection).toContain("studio packet");
  state.clock++;
  expect(context.systemPromptSection).not.toContain("studio packet");
  await context.refresh!();
  state.clock -= 15_000;
  expect(context.systemPromptSection).not.toContain("studio packet");
});

it.each(["full store", "minimal adapter"])(
  "does not dispatch an already serialized overview after a source edit (%s)",
  async (kind) => {
    const { state, reads } = orientationFixture();
    let revision = 0;
    if (kind === "full store") reads.ownerOrientation!.dispatchStamp = () => String(revision);
    const context = await prepareTurnContext(reads, owner, "inventory", () => true, "UTC")!(
      new AbortController().signal,
    );
    const allowed = context.guardStart!();
    expect(context.systemPromptSection).toContain("private orientation");
    expect(allowed()).toBe(true);
    state.version++;
    revision++;
    expect(allowed()).toBe(false);
    expect(context.systemPromptSection).not.toContain("private orientation");
  },
);

it("rechecks an unchanged overview once before sending without renewing the original guard", async () => {
  const { state, reads, read } = orientationFixture();
  reads.ownerOrientation!.dispatchStamp = () => String(state.version);
  const context = await prepareTurnContext(reads, owner, "draft", () => true, "UTC")!(
    new AbortController().signal,
  );
  const allowed = context.guardStart!();
  const first = context.systemPromptSection;
  expect(first).toContain("private orientation");
  expect(context.guardStart!("inherited").revalidate).toBeUndefined();
  state.version++;
  expect(allowed()).toBe(false);
  const renewed = await allowed.revalidate!();
  expect(renewed?.()).toBe(true);
  expect(read).toHaveBeenCalledTimes(2);
  expect(context.systemPromptSection).toBe(first);
  expect(allowed()).toBe(false);
  state.version++;
  expect(renewed?.()).toBe(false);
});

it.each([false, true])(
  "samples a moving journal before rechecking a bound view (continuous %s)",
  async (continuous) => {
    vi.useFakeTimers();
    const { state, reads, read } = orientationFixture();
    reads.ownerOrientation!.dispatchStamp = () => String(state.version);
    reads.contextDispatchStamp = reads.ownerOrientation!.dispatchStamp;
    reads.profileSection = () => Promise.resolve("owner fact");
    reads.namedPagesNote = () => "page hint";
    const context = await prepareTurnContext(reads, owner, "draft", () => true, "UTC")!(
      new AbortController().signal,
    );
    const guard = context.guardStart!();
    state.version++;
    // One write every four milliseconds. A burst ends at 16 ms. A
    // continuous stream occupies the whole sampling budget.
    const writer = setInterval(() => state.version++, 4);
    if (!continuous) setTimeout(() => clearInterval(writer), 17);
    try {
      const pending = guard.revalidate!();
      await vi.advanceTimersByTimeAsync(160);
      const checked = await pending;
      expect(checked?.() ?? false).toBe(!continuous);
      expect(read).toHaveBeenCalledTimes(continuous ? 1 : 2);
      expect(guard()).toBe(false);
    } finally {
      clearInterval(writer);
    }
  },
);

it.each(["before binding", "journal before binding", "during refresh", "after refresh"] as const)(
  "compares only the sections actually included in a chat (%s)",
  async (when) => {
    const { state, reads, read } = orientationFixture();
    let journal = "initial";
    reads.ownerOrientation!.dispatchStamp = () => journal;
    reads.contextDispatchStamp = reads.ownerOrientation!.dispatchStamp;
    reads.profileSection = () => Promise.resolve("owner fact");
    reads.namedPagesNote = () => "page hint";
    let finishing = false;
    reads.ownerOrientation!.dataVersion = () => {
      const sampled = state.version;
      if (finishing) {
        // Immediately after the last version sample of a stable worker read.
        finishing = false;
        state.version++;
      }
      return sampled;
    };
    let attachment = "draft task";
    const sent: string[] = [];
    const session = new AgentSession({
      sessionId: "handoff",
      tools: [],
      systemPrompt: "fixed",
      systemPromptSection: () => attachment,
      caller: owner,
      backend: {
        name: "held",
        model: "fixture",
        async *runTurn(input) {
          const context = input[dispatchContext]!;
          const first = context.guardStart!();
          if (when === "journal before binding") journal = "intermediate";
          if (when.endsWith("before binding")) state.version++;
          const original = context.read(first);
          if (original.userMessage.includes("page hint") === (when !== "journal before binding"))
            sent.push("note");
          journal = "new commit";
          state.version++;
          read.mockImplementationOnce(() => {
            finishing = when === "during refresh";
            return Promise.resolve("private orientation draft");
          });
          const confirmed = await first.revalidate!();
          if (when !== "during refresh") state.version++;
          // A fresh request still has to do a fresh read. Only a comparison
          // against the already serialized input uses the checked selection.
          if (!context.read().systemPrompt.includes("private orientation")) sent.push("omitted");
          const compared = context.read(first, "compare");
          if (
            confirmed?.() &&
            compared.systemPrompt === original.systemPrompt &&
            compared.userMessage === original.userMessage
          )
            sent.push("same");
          attachment = "edited task";
          if (context.read(first, "compare").systemPrompt.includes(attachment)) sent.push("live");
          journal = "changed again";
          if (
            !confirmed?.() &&
            !context.read(first, "compare").systemPrompt.includes("private orientation")
          )
            sent.push("revoked");
          yield {
            type: "agent.message.end",
            payload: {
              sessionId: input.sessionId,
              messageId: input.messageId,
              stopReason: "end_turn",
            },
          };
        },
      },
    });
    const prepareContext = prepareTurnContext(reads, owner, "draft", () => true, "UTC");
    const turn = session.send("draft", { prepareContext });
    expect(await turn.completion).toMatchObject({ stopReason: "end_turn" });
    expect(read).toHaveBeenCalledTimes(when.endsWith("before binding") ? 1 : 2);
    expect(sent).toEqual(["note", "omitted", "same", "live", "revoked"]);
  },
);

it.each(["profile", "overview"] as const)(
  "checks %s expiry only when the request included it, even on another read",
  async (part) => {
    const { state, reads, read } = orientationFixture();
    const validUntil = state.clock + 1000;
    reads.ownerOrientation!.dispatchStamp = () => "unchanged";
    if (part === "profile") {
      reads.profileSection = () => Promise.resolve({ text: "time limited", validUntil });
    } else {
      read.mockResolvedValue({ text: "time limited", highlights: "", candidates: [], validUntil });
    }
    const context = await prepareTurnContext(reads, owner, "draft", () => true, "UTC")!(
      new AbortController().signal,
    );
    const included = context.guardStart!();
    const omitted = context.guardStart!();
    expect(included.readSections!().systemPromptSection).toContain("time limited");
    state.clock = validUntil;
    expect(omitted.readSections!().systemPromptSection).not.toContain("time limited");
    expect(omitted()).toBe(true);
    expect(included()).toBe(false);
    // A later empty read cannot change what was in the original message.
    included.readSections!();
    expect(included()).toBe(false);
    state.erasures++;
    expect(omitted()).toBe(false);
  },
);

it.each(["unchanged", "edit", "erasure"] as const)(
  "checks the overview after a write during profile refresh (%s)",
  async (change) => {
    const { reads, state, read } = orientationFixture();
    let journal = "a";
    reads.contextDispatchStamp = () => journal;
    reads.profileSection = async () => {
      if (journal === "b") {
        state.version++;
        if (change === "edit") read.mockResolvedValue("new overview");
        if (change === "erasure") state.erasures++;
      }
      return "personal fact";
    };
    const context = await prepareTurnContext(reads, owner, "draft", () => true, "UTC")!(
      new AbortController().signal,
    );
    expect(context.systemPromptSection).toContain("private orientation draft");
    journal = "b";
    await context.refresh?.();
    if (change === "unchanged") {
      expect(context.systemPromptSection).toContain("private orientation draft");
      expect(context.systemPromptSection).toContain("personal fact");
    } else {
      expect(context.systemPromptSection).not.toContain("orientation");
      expect(context.systemPromptSection).not.toContain("new overview");
    }
  },
);

it.each(["same", "changed proof"] as const)(
  "shares one refresh deadline without letting a stalled profile starve the brief (%s)",
  async (change) => {
    vi.useFakeTimers();
    const { reads, read, state } = orientationFixture();
    reads.ownerOrientation!.dispatchStamp = () => String(state.version);
    reads.contextDispatchStamp = reads.ownerOrientation!.dispatchStamp;
    const brief = {
      text: "Today's plan",
      highlights: "",
      candidates: [],
      validUntil: state.clock + 1000,
    };
    read.mockResolvedValue(brief);
    const slow = Promise.withResolvers<string>();
    reads.profileSection = vi
      .fn()
      .mockResolvedValueOnce("personal fact")
      .mockReturnValue(slow.promise);
    const context = await prepareTurnContext(reads, owner, "draft", () => true, "UTC")!(
      new AbortController().signal,
    );
    state.version++;
    if (change === "changed proof")
      read.mockResolvedValue({ ...brief, validUntil: state.clock + 500 });
    const refreshed = vi.fn();
    const pending = context.refresh!().then(refreshed);
    await vi.advanceTimersByTimeAsync(199);
    expect(refreshed).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(refreshed).toHaveBeenCalledTimes(1);
    await pending;
    expect(read).toHaveBeenCalledTimes(2);
    slow.resolve("personal fact");
    await context.refresh!();
    expect(context.systemPromptSection).not.toContain("personal fact");
    expect(context.systemPromptSection?.includes(brief.text)).toBe(change === "same");
  },
);

it.each([2, 3])(
  "shares four overview reads across a late profile write after %i collisions",
  async (collisions) => {
    vi.useFakeTimers();
    const { reads, read, state } = orientationFixture();
    let journal = "a";
    reads.ownerOrientation!.dispatchStamp = () => String(state.version);
    reads.contextDispatchStamp = () => journal;
    const profile = Promise.withResolvers<string>();
    reads.profileSection = () =>
      journal === "b" ? profile.promise : Promise.resolve("personal fact");
    const context = await prepareTurnContext(reads, owner, "draft", () => true, "UTC")!(
      new AbortController().signal,
    );
    state.version++;
    journal = "b";
    for (let i = 0; i < collisions; i++) {
      read.mockImplementationOnce(async () => {
        state.version++;
        return "private orientation draft";
      });
    }
    const pending = context.refresh!();
    await vi.advanceTimersByTimeAsync(60);
    expect(read).toHaveBeenCalledTimes(collisions + 2);
    state.version++;
    profile.resolve("personal fact");
    await vi.advanceTimersByTimeAsync(40);
    await pending;
    expect(read).toHaveBeenCalledTimes(5); // Initial view and four checks.
    expect(context.systemPromptSection?.includes("private orientation draft")).toBe(
      collisions === 2,
    );
    expect(context.systemPromptSection).toContain("personal fact");
  },
);

it.each(["fresh", "serialized"] as const)(
  "checks a commit just after the last snapshot sample before sending a %s overview",
  async (stage) => {
    vi.useFakeTimers();
    const { state, reads, read } = orientationFixture();
    reads.ownerOrientation!.dispatchStamp = () => String(state.version);
    let finishing = false;
    reads.ownerOrientation!.dataVersion = () => {
      const version = state.version;
      if (finishing) {
        finishing = false;
        state.version++;
      }
      return version;
    };
    const context = await prepareTurnContext(reads, owner, "draft", () => true, "UTC")!(
      new AbortController().signal,
    );
    const guard = context.guardStart!();
    const original = guard.readSections!().systemPromptSection;
    expect(original).toContain("private orientation draft");
    state.version++;
    read.mockImplementationOnce(async () => {
      // The worker returned a stable selection. The writer commits
      // immediately after the gateway samples its version.
      finishing = true;
      return "private orientation draft";
    });
    const pending = stage === "fresh" ? context.refresh!() : guard.revalidate!();
    await vi.advanceTimersByTimeAsync(210);
    const renewed = await pending;
    expect(guard()).toBe(false);
    if (stage === "fresh") {
      const fresh = context.guardStart!();
      expect(fresh.readSections?.().systemPromptSection).toBe(original);
      expect(fresh()).toBe(true);
    } else {
      expect(renewed?.()).toBe(true);
      expect(guard.readSections!("compare").systemPromptSection).toBe(original);
    }
    expect(read).toHaveBeenCalledTimes(3);
  },
);

it.each([
  "before binding",
  "during binding",
  "before fetch",
  "changed proof",
  "changed attachment",
  "lost permission",
  "second recheck with changed proof",
  "second recheck with lost permission",
] as const)("checks the first model request across a commit (%s)", async (stage) => {
  const { state, reads, read } = orientationFixture();
  const stamp = () => String(state.version);
  const secondRecheck = stage.startsWith("second recheck");
  let commitDuringProfile = false;
  reads.ownerOrientation!.dispatchStamp = stamp;
  reads.contextDispatchStamp = () => {
    // Commit after the overview qualified, before the profile and page
    // sample their own revisions. Both can still return identical text.
    if (commitDuringProfile) {
      commitDuringProfile = false;
      state.version++;
    }
    return stamp();
  };
  reads.namedPagesNote = () => "page hint";
  reads.profileSection = async () => "private fact";
  const snapshot = {
    text: "private orientation draft",
    highlights: "",
    candidates: [],
    validUntil: state.clock + 1000,
  };
  read.mockResolvedValue(snapshot);
  let attachment = "live attachment";
  const dispatched: string[] = [];
  let view = "";
  let bindings = 0;
  const prepare = prepareTurnContext(reads, owner, "draft", () => true, "UTC", undefined, {
    bind(guard) {
      guard.onDispatch = () => dispatched.push(view);
      if (++bindings === 1 && stage === "during binding") state.version++;
    },
    system(section) {
      view = section.view ?? "";
    },
    pages() {
      // At this point the first prompt's sections have been assembled.
      if (bindings !== 1 || stage.endsWith("binding") || state.version !== 3) return;
      state.version++;
      if (secondRecheck)
        read.mockImplementationOnce(async () => {
          commitDuringProfile = true;
          return snapshot;
        });
      read.mockImplementationOnce(async () => {
        if (stage.endsWith("lost permission")) state.erasures++;
        if (stage === "changed attachment") attachment = "revised attachment";
        return stage === "before fetch"
          ? snapshot
          : { ...snapshot, validUntil: snapshot.validUntil + 1 };
      });
    },
  })!;
  const session = new AgentSession({
    sessionId: "admission",
    caller: owner,
    systemPrompt: "fixed",
    systemPromptSection: () => attachment,
    tools: [],
    backend: new HttpChatBackend({ baseUrl: "http://localhost:18084", model: "fixture" }),
  });
  const wire = vi
    .spyOn(globalThis, "fetch")
    .mockImplementation(
      async () =>
        new Response(
          'data: {"choices":[{"delta":{"content":"done"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
          { headers: { "content-type": "text/event-stream" } },
        ),
    );
  try {
    const turn = session.send("draft", {
      prepareContext: async (...args) => {
        const context = await prepare(...args);
        const refresh = context.refresh!;
        context.refresh = async () => {
          await refresh();
          if (stage === "before binding") state.version++;
        };
        return context;
      },
    });
    const end = await turn.completion;
    expect(read).toHaveBeenCalledTimes(secondRecheck ? 3 : 2);
    if (stage.endsWith("lost permission") || stage === "changed attachment") {
      expect(end.stopReason).toBe("error");
      expect(wire).not.toHaveBeenCalled();
      expect(dispatched).toEqual([]);
      return;
    }
    expect(end.stopReason).toBe("end_turn");
    expect(wire).toHaveBeenCalledOnce();
    expect(wire.mock.calls[0]![1]!.method).toBe("POST");
    const sent = String(wire.mock.calls[0]![1]!.body);
    expect(sent).toContain("live attachment");
    expect(sent).toContain("draft");
    if (stage.endsWith("changed proof")) {
      expect(sent).not.toMatch(/private|page hint/);
      expect(dispatched).toEqual([""]);
    } else {
      expect(sent).toContain(snapshot.text);
      expect(sent).toContain("private fact");
      expect(sent).toContain("page hint");
      expect(dispatched).toEqual([snapshot.text]);
    }
  } finally {
    wire.mockRestore();
  }
});

it.each([
  "profile",
  "note",
  "profile edit",
  "note edit",
  "view and profile edit",
  "graph",
  "revoked",
] as const)("checks optional sections independently on the first HTTP send (%s)", async (stage) => {
  const { reads, state } = orientationFixture();
  const view = stage === "graph" || stage.startsWith("view");
  const profile = !stage.startsWith("note");
  const generation = () => String(state.version);
  reads.contextDispatchStamp = generation;
  reads.ownerOrientation!.dispatchStamp = generation;
  if (stage === "graph") reads.ownerOrientation!.dataVersion = () => 3;
  const section = vi.fn(() =>
    stage.endsWith("edit") && state.version !== 3 ? "changed detail" : "original detail",
  );
  if (profile) reads.profileSection = async () => section();
  else reads.namedPagesNote = section;
  let bound = false;
  const prepare = prepareTurnContext(reads, owner, "draft", () => view, "UTC", undefined, {
    bind() {
      bound = true;
    },
    system() {},
    pages() {
      if (!bound || state.version !== 3) return;
      state.version++;
      if (stage === "revoked") state.erasures++;
    },
  });
  const session = new AgentSession({
    sessionId: "preflight",
    caller: owner,
    systemPrompt: "fixed",
    tools: [],
    backend: new HttpChatBackend({ baseUrl: "http://localhost:18084", model: "fixture" }),
  });
  const wire = vi
    .spyOn(globalThis, "fetch")
    .mockImplementation(
      async () =>
        new Response(
          'data: {"choices":[{"delta":{"content":"done"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
          { headers: { "content-type": "text/event-stream" } },
        ),
    );
  try {
    const end = await session.send("draft", { prepareContext: prepare }).completion;
    if (stage === "revoked") {
      expect(wire).not.toHaveBeenCalled();
      expect(end.stopReason).toBe("error");
      return;
    }
    expect(end.stopReason).toBe("end_turn");
    expect(wire).toHaveBeenCalledOnce();
    const body = String(wire.mock.calls[0]![1]!.body);
    expect(body).toContain("draft");
    expect(body).not.toContain("changed detail");
    if (stage.endsWith("edit") || stage === "graph")
      expect(body).not.toMatch(/original detail|private orientation/);
    else expect(body).toContain("original detail");
    if (stage !== "graph") expect(section).toHaveBeenCalledTimes(2);
  } finally {
    wire.mockRestore();
  }
});

it("rechecks the profile and page hint on the same commit as the overview", async () => {
  const { state, reads } = orientationFixture();
  const journal = () => String(state.version);
  reads.contextDispatchStamp = journal;
  reads.ownerOrientation!.dispatchStamp = journal;
  const profile = vi.fn(() =>
    Promise.resolve({ text: "personal fact", validUntil: state.clock + 1000 }),
  );
  const hint = vi.fn(() => "bookmarked page");
  reads.profileSection = profile;
  reads.namedPagesNote = hint;
  const context = await prepareTurnContext(reads, owner, "draft", () => true, "UTC")!(
    new AbortController().signal,
  );
  const check = context.guardStart!();
  const first = context.systemPromptSection;
  expect(first).toContain("personal fact");
  expect(context.modelNote).toBe("bookmarked page");
  state.version++;
  expect(check()).toBe(false);
  const renewed = await check.revalidate!();
  expect(renewed?.()).toBe(true);
  expect(check()).toBe(false);
  expect(context.systemPromptSection).toBe(first);
  expect(context.modelNote).toBe("bookmarked page");
  expect(profile).toHaveBeenCalledTimes(2);
  expect(hint).toHaveBeenCalledTimes(2);
  state.clock += 1000;
  expect(renewed?.()).toBe(false);
});

it.each([
  "edit",
  "exclusion",
  "erasure",
  "cancel",
  "clock",
  "lab",
  "stamp",
  "empty stamp",
  "only stamp",
  "read error",
  "profile",
  "profile expiry",
  "note",
  "new deadline",
  "new proof",
  "new proof during a commit",
] as const)(
  "keeps a serialized overview off the wire on %s during revalidation",
  async (change) => {
    const { state, reads, read } = orientationFixture();
    const controller = new AbortController();
    let stamp: string | undefined = "original";
    reads.ownerOrientation!.dispatchStamp = () => stamp;
    reads.contextDispatchStamp = () => stamp;
    if (change === "profile")
      reads.profileSection = () => Promise.resolve("personal fact " + stamp);
    if (change === "profile expiry")
      reads.profileSection = () =>
        Promise.resolve({
          text: "personal fact",
          validUntil: state.clock + (stamp === "original" ? 5000 : 4000),
        });
    if (change === "note") reads.namedPagesNote = () => "bookmarked page " + stamp;
    const evidence = {
      documentId: "doc",
      sourceId: "source",
      revision: "old",
      line: ["a label"],
      scheduled: false,
    };
    const snapshot = {
      text: "old inventory",
      highlights: "",
      candidates: [evidence],
      validUntil: state.clock + 15_000,
    };
    read.mockResolvedValue(snapshot);
    const context = await prepareTurnContext(reads, owner, "draft", () => state.brain, "UTC")!(
      controller.signal,
    );
    const allowed = context.guardStart!();
    expect(context.systemPromptSection).toContain(snapshot.text);
    expect(allowed.revalidate).toBeDefined();
    if (change !== "only stamp") state.version++;
    stamp = change === "stamp" ? undefined : change === "empty stamp" ? "" : "after";
    read.mockImplementationOnce(async () => {
      // Apply the change after all three optional reads have started.
      await Promise.resolve();
      if (change === "edit") return "different words";
      if (change === "new deadline") return { ...snapshot, validUntil: snapshot.validUntil + 1 };
      if (change === "new proof during a commit") state.version++;
      if (change === "new proof" || change === "new proof during a commit")
        return { ...snapshot, candidates: [{ ...evidence, revision: "new" }] };
      if (change === "exclusion") state.excludedSources.push("new");
      if (change === "erasure") state.erasures++;
      if (change === "cancel") controller.abort();
      if (change === "clock") state.clock = snapshot.validUntil;
      if (change === "lab") state.brain = false;
      if (change === "read error") throw new Error("could not check");
      return snapshot;
    });
    expect(allowed()).toBe(false);
    const renewed = await allowed.revalidate?.();
    expect(renewed?.() ?? false).toBe(false);
    expect(allowed()).toBe(false);
  },
);

it("never revalidates a prompt carrying original source receipts", async () => {
  const { state, reads } = orientationFixture();
  reads.ownerOrientation!.dispatchStamp = () => String(state.version);
  const context = await prepareTurnContext(reads, owner, "draft", () => true, "UTC", {
    prepare: () =>
      Promise.resolve({ valid: () => true, canContinue: () => true, packet: () => undefined }),
    excerpts: undefined,
    observe: () => {},
  })!(new AbortController().signal, { sessionId: "one", messageId: "two" });
  expect(context.systemPromptSection).toContain("private orientation");
  expect(context.sourcePassages).toBeDefined();
  const allowed = context.guardStart!();
  expect(allowed()).toBe(true);
  expect(allowed.revalidate).toBeUndefined();
  state.version++;
  expect(allowed()).toBe(false);
});

it("doesn't guard an already withdrawn overview across an unrelated ingest", async () => {
  const { state, reads, read } = orientationFixture();
  reads.ownerOrientation!.dispatchStamp = () => String(state.version);
  const context = await prepareTurnContext(reads, owner, "inventory", () => true, "UTC")!(
    new AbortController().signal,
  );
  expect(context.systemPromptSection).toContain("private orientation");
  read.mockResolvedValueOnce("");
  ++state.version;
  await context.refresh!();
  const allowed = context.guardStart!();
  expect(context.systemPromptSection).not.toContain("private orientation");
  ++state.version;
  expect(allowed()).toBe(true);
  ++state.erasures;
  expect(allowed()).toBe(false);
});

it("uses the view check if an optional dispatch stamp cannot be read", async () => {
  const { reads, state } = orientationFixture();
  reads.ownerOrientation!.dispatchStamp = () => {
    throw Error("missing auxiliary table");
  };
  const context = await prepareTurnContext(reads, owner, "inventory", () => true, "UTC")!(
    new AbortController().signal,
  );
  const allowed = context.guardStart!();
  expect(allowed()).toBe(true);
  expect(context.systemPromptSection).toContain("private orientation");
  ++state.version;
  expect(allowed()).toBe(false);
});
it.each(["profile", "page"] as const)(
  "rechecks an independent %s without an overview, retaining only byte-identical sections",
  async (kind) => {
    let stamp = 0;
    const section = (id: typeof kind) =>
      id === kind && stamp === 2 ? "replacement" : "initial " + id;
    const read = vi.fn(async () => section("profile"));
    const page = vi.fn(() => section("page"));
    const context = await prepareTurnContext(
      { contextDispatchStamp: () => String(stamp), profileSection: read, namedPagesNote: page },
      owner,
      "turn",
      () => true,
      "UTC",
    )!(new AbortController().signal);
    const ok = context.guardStart!();
    const inherit = context.guardStart!("inherited");
    expect(context.systemPromptSection).toContain("initial profile");
    expect(context.modelNote).toBe("initial page");
    await context.refresh!();
    expect(read).toHaveBeenCalledTimes(1);
    stamp++;
    expect(context.systemPromptSection).not.toContain("initial");
    expect(context.modelNote).toBe("");
    expect(ok()).toBe(false);
    expect(inherit()).toBe(false);
    await context.confirmInherited!();
    expect(inherit()).toBe(true);
    // A new validation cannot revive an old, unsent packet.
    expect(ok()).toBe(false);
    expect(context.systemPromptSection).toContain("initial profile");
    expect(context.modelNote).toBe("initial page");
    expect(read).toHaveBeenCalledTimes(2);
    const rebound = context.guardStart!();
    stamp++;
    expect(rebound()).toBe(false);
    await context.confirmInherited!();
    expect(inherit()).toBe(false);
    const fields = () => [context.systemPromptSection, context.modelNote].join(" ");
    expect(fields()).not.toContain("initial " + kind);
    expect(fields()).not.toContain("replacement");
    expect(fields()).toContain(kind === "page" ? "initial profile" : "initial page");
    stamp++;
    await context.refresh!();
    expect(fields()).not.toContain("initial " + kind);
  },
);
it("never adds an unguarded profile or page hint if its stamp recovers after binding", async () => {
  let stamp: string | undefined = "first";
  let now = 150;
  const { inputs, open, send } = fixture({
    ownerClock: () => now,
    contextDispatchStamp: () => stamp,
    profileSection: async () => ({ text: "personal fact", validUntil: 151 }),
    namedPagesNote: () => "page hint",
  });
  await send(await open(owner), "question");
  const context = inputs[0]![dispatchContext]!;
  const included = context.guardStart!();
  expect(context.read(included).systemPrompt).toContain("personal fact");
  expect(context.read(included).userMessage).toContain("page hint");
  stamp = undefined;
  const omitted = context.guardStart!();
  stamp = "first";
  const prompt = context.read(omitted);
  expect(prompt.systemPrompt).not.toContain("personal fact");
  expect(prompt.userMessage).toBe("question");
  now++;
  stamp = "second";
  expect(included()).toBe(false);
  expect(omitted()).toBe(true);
});

it("rejects a profile that expires without another write, including on inherited calls", async () => {
  let now = 150;
  const context = await prepareTurnContext(
    {
      ownerClock: () => now,
      contextDispatchStamp: () => "v1",
      profileSection: async () => ({ text: "just valid", validUntil: 151 }),
    },
    owner,
    "turn",
  )!(new AbortController().signal);
  const admitted = context.guardStart!();
  const inherited = context.guardStart!("inherited");
  expect(context.systemPromptSection).toContain("just valid");
  expect(admitted()).toBe(true);
  now++;
  expect(context.systemPromptSection).not.toContain("just valid");
  expect(admitted()).toBe(false);
  expect(inherited()).toBe(false);
  await context.refresh!();
  now--;
  expect(context.systemPromptSection).not.toContain("just valid");
});
it.each(["same", "edit", "expiry", "erased", "unreadable"] as const)(
  "checks an interrupted opening fact once under the original deadline (%s)",
  async (change) => {
    let revision: number | undefined = 1;
    let erasures = 0;
    const profileSection = vi.fn(async () => {
      const first = revision === 1;
      if (first) {
        revision = change === "unreadable" ? undefined : 2;
        if (change === "erased") erasures++;
      }
      return {
        text: !first && change === "edit" ? "replacement" : "original fact",
        validUntil: !first && change === "expiry" ? 30 : 20,
      };
    });
    const prepare = prepareTurnContext(
      {
        contextDispatchStamp: () => revision?.toString(),
        ownerClock: () => 10,
        contextErasureGeneration: () => erasures,
        profileSection,
      },
      owner,
      "draft",
      () => false,
      "UTC",
    )!;
    const context = await prepare(new AbortController().signal);
    expect(profileSection).toHaveBeenCalledTimes(
      change === "erased" || change === "unreadable" ? 1 : 2,
    );
    expect(context.systemPromptSection?.includes("original fact")).toBe(change === "same");
    expect(context.systemPromptSection).not.toContain("replacement");
  },
);

it("does not bless a page or fact that changed during its initial read", async () => {
  let stamp = 1;
  const prepare = prepareTurnContext(
    {
      contextDispatchStamp: () => String(stamp),
      profileSection: async () => {
        await Promise.resolve();
        stamp++;
        return "early profile";
      },
      namedPagesNote: async () => {
        await Promise.resolve();
        stamp++;
        return "old title";
      },
    },
    owner,
    "turn",
    () => true,
    "UTC",
  )!;
  const context = await prepare(new AbortController().signal);
  expect(context.systemPromptSection).not.toContain("early profile");
  expect(context.modelNote).not.toContain("old title");
});

it("gives a binding retry only the time left since refresh started", async () => {
  vi.useFakeTimers();
  const { state, reads, read } = orientationFixture();
  reads.ownerOrientation!.dispatchStamp = () => "unchanged";
  const context = await prepareTurnContext(reads, owner, "draft", () => true, "UTC")!(
    new AbortController().signal,
  );
  await context.refresh!();
  await vi.advanceTimersByTimeAsync(180);
  state.version++;
  read.mockImplementationOnce(() => new Promise<never>(() => {}));
  const pending = context.guardStart!().retryBinding!();
  await vi.advanceTimersByTimeAsync(19);
  expect(read).toHaveBeenCalledTimes(2);
  const stop = read.mock.calls[1]![1];
  expect(stop.aborted).toBe(false);
  await vi.advanceTimersByTimeAsync(1);
  expect(stop.aborted).toBe(true);
  await pending;
  expect(context.systemPromptSection).not.toContain("private orientation");
  expect(context.guardStart!().retryBinding).toBeUndefined();
});

it.each([2, 3])(
  "shares four worker reads across refresh and binding after %i collisions",
  async (collisions) => {
    vi.useFakeTimers();
    const { state, reads, read } = orientationFixture();
    reads.ownerOrientation!.dispatchStamp = () => "unchanged";
    const context = await prepareTurnContext(reads, owner, "draft", () => true, "UTC")!(
      new AbortController().signal,
    );
    state.version++;
    for (let i = 0; i < collisions; i++)
      read.mockImplementationOnce(async () => {
        state.version++;
        return "private orientation draft";
      });
    const refreshed = context.refresh!();
    await vi.advanceTimersByTimeAsync(60);
    await refreshed;
    expect(read).toHaveBeenCalledTimes(collisions + 2);
    const guard = context.guardStart!();
    state.version++;
    expect(guard.readSections!().systemPromptSection).not.toContain("private orientation");
    const retry = guard.retryBinding?.();
    await vi.advanceTimersByTimeAsync(40);
    await retry;
    expect(read).toHaveBeenCalledTimes(5); // Admission and four checks.
    expect(context.systemPromptSection?.includes("private orientation")).toBe(collisions === 2);
    expect(context.guardStart!().retryBinding).toBeUndefined();
  },
);

it.each(["new proof", "erasure"] as const)(
  "permanently withdraws identical text on a binding retry with %s",
  async (change) => {
    vi.useFakeTimers();
    const { state, reads, read } = orientationFixture();
    reads.ownerOrientation!.dispatchStamp = () => "unchanged";
    reads.profileSection = async () => "independent profile";
    const original = {
      documentId: "doc",
      sourceId: "source",
      revision: "first",
      line: ["event"],
      scheduled: true,
    };
    const view = { text: "private event", highlights: "", candidates: [original] };
    read.mockResolvedValue(view);
    const context = await prepareTurnContext(reads, owner, "draft", () => true, "UTC")!(
      new AbortController().signal,
    );
    await context.refresh!();
    expect(context.systemPromptSection).toContain(view.text);
    state.version++;
    read.mockImplementationOnce(async () => {
      if (change === "new proof")
        return { ...view, candidates: [{ ...original, revision: "second" }] };
      state.erasures++;
      return view;
    });
    const retry = context.guardStart!().retryBinding!();
    await vi.advanceTimersByTimeAsync(20);
    await retry;
    expect(context.systemPromptSection).not.toContain(view.text);
    const hasProfile = context.systemPromptSection?.includes("independent profile");
    expect(hasProfile).toBe(change === "new proof");
    state.version++;
    const later = context.refresh!();
    await vi.advanceTimersByTimeAsync(200);
    await later;
    expect(context.systemPromptSection).not.toContain(view.text);
    expect(read).toHaveBeenCalledTimes(2);
  },
);
