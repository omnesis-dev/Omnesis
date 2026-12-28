// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import Database from "better-sqlite3";
import { afterEach, expect, it, vi } from "vitest";
import { AgentSession, type ChatBackend, type ToolCaller, type TurnInput } from "@omnesis/agent";
import {
  createDecisionPayloadTables,
  prepareDecisionPayloadErasureReader,
} from "../brain/decision-payload.js";
import { AgentService } from "./service.js";
import { buildSystemPrompt } from "./system-prompt.js";
import { prepareTurnContext, type TurnContextReads } from "./turn-context.js";

const owner = { kind: "operator" } as const;
const client = "token:fixture";
const services: AgentService[] = [];

afterEach(async () => {
  vi.useRealTimers();
  for (const service of services.splice(0)) await service.dispose();
});

function fixture(
  reads: TurnContextReads,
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
      ? (_, { ownerRecall }) =>
          buildSystemPrompt({
            brainEnabled: brain(),
            experimental: true,
            memoryWrites: true,
            ownerRecall,
          })
      : "fixed",
    labEnabled: (id) => (id === "tasks" ? tasks() : id === "brain" && brain()),
    useBrainKnowledgeMode: knowledge ? "check_stale_claims" : "off",
    ports: {
      search: { search: async (q) => ({ query: q.query, durationMs: 1, results: [] }) },
      document: { fetch: async () => null, supportsKnowledgeAliases: recallTools },
    },
    broadcastEvent(event) {
      events.push(event);
      if (event.type === "agent.message.end") finished.resolve();
    },
  });
  services.push(service);
  const open = async (caller?: ToolCaller) =>
    (await service.createSession(client, { caller })).sessionId;
  const send = (sessionId: string, text: string) => {
    finished = Promise.withResolvers<void>();
    service.sendMessage(client, sessionId, text);
    return finished.promise;
  };
  return { service, open, send, inputs, events, backend };
}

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
    const check = async (allowed: boolean) => {
      await send(id, "Which opening?");
      const turn = inputs.at(-1)!;
      expect(turn.systemPrompt.includes("knowledge_recall")).toBe(allowed);
      expect(turn.tools.some((tool) => tool.name === "knowledge_recall")).toBe(allowed);
      expect(turn.caller).toEqual(caller);
    };
    await check(caller === owner);
    enabled = false;
    await service.refreshLabFeatures();
    await check(false);
    enabled = true;
    await service.refreshLabFeatures();
    await service.createSession(client, { resumeFromId: id, caller, profile: "voice" });
    await check(caller === owner);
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
