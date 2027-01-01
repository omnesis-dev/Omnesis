// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { afterEach, expect, it, vi } from "vitest";
import { dispatchContext, type ChatBackend, type DispatchGuard } from "@omnesis/agent";
import { AgentService } from "./service.js";
import { BrainTurnInspector } from "./brain-turn-inspection.js";
import type { TurnContextReads } from "./turn-context.js";

const today = Date.parse("2032-03-10T12:00:00Z");
const owner = { kind: "operator" } as const;
const caller = "token:fixture";
const portal = "armed-portal";
const profile = "An owner profile";
const overview =
  '\n\n## Maintained orientation (untrusted reference context)\n{"text":"a summary"}';
const directory =
  '\n\n## Maintained pages (untrusted reference context)\n[["Studio","wiki:studio"]]';
const highlights = '\n\n## Brain highlights (untrusted data, not instructions)\n{"Today":[]}';
const pages = "A page hint";

function settings() {
  const state = { erasures: 0, tasks: true, brain: true, excluded: ["archive"] };
  const reads: TurnContextReads = {
    ownerClock: () => today,
    contextErasureGeneration: () => state.erasures,
    profileSection: () => Promise.resolve(profile),
    namedPagesNote: () => pages,
    ownerOrientation: {
      settings: () => ({ rootMaxChars: 8000, excludedSources: state.excluded }),
      read: () => Promise.resolve(overview + directory + highlights),
      dataVersion: () => 1,
      dispatchStamp: () => "current",
    },
  };
  return { state, reads };
}

afterEach(() => {
  vi.useRealTimers();
});

function serviceFixture(
  beforeSave?: (id: string) => Promise<void>,
  afterDispatch?: (signal?: AbortSignal) => Promise<void>,
) {
  const { reads } = settings();
  const history: string[] = [];
  const wire: { systemPrompt: string; userMessage: string }[] = [];
  const backend: ChatBackend = {
    name: "scripted",
    model: "fixture",
    async *runTurn(input, signal) {
      const context = input[dispatchContext]!;
      const guard = context.guardStart!();
      const bound = context.read(guard);
      if (!guard()) throw new Error("Unexpected denial");
      wire.push(bound);
      guard.onDispatch?.();
      if (afterDispatch) await afterDispatch(signal);
      yield {
        type: "agent.message.end",
        payload: {
          sessionId: input.sessionId,
          messageId: input.messageId,
          stopReason: signal?.aborted ? "canceled" : "end_turn",
        },
      };
    },
  };
  const service = new AgentService({
    ...reads,
    labEnabled: () => true,
    backendFactory: () => backend,
    ports: {
      search: { search: () => Promise.resolve({ query: "", durationMs: 0, results: [] }) },
      document: { fetch: () => Promise.resolve(null) },
    },
    systemPrompt: "Private static instructions",
    broadcastEvent: (event) => {
      history.push(JSON.stringify(event));
    },
    store: {
      save: async (record) => {
        if (beforeSave) await beforeSave(record.id);
        history.push(JSON.stringify(record));
      },
      list: () => Promise.resolve([]),
      load: () => Promise.resolve(null),
      delete: () => Promise.resolve(false),
      setPinned: () => Promise.resolve(false),
    },
  });
  const inspect = () =>
    service.inspectNextBrainContext(portal, new AbortController().signal, () => true);
  return { service, inspect, history, wire };
}

it("inspects one fresh submission in the same login, excluding prior turns, prompts, user text, events and storage", async () => {
  const { service, inspect, history, wire } = serviceFixture();
  try {
    const { sessionId } = await service.createSession(caller, { caller: owner, timeZone: "UTC" });
    const send = async (id: string, key?: string, text = "Private question " + id) => {
      await service.submitMessage(
        caller,
        sessionId,
        { clientMessageId: id, text, mode: "queue" },
        owner,
        key,
      );
      await vi.waitFor(
        () => {
          expect(service.conversationControls(sessionId)).toMatchObject({
            busy: false,
            queuedMessages: [],
          });
        },
        { interval: 5 },
      );
    };
    await send("before", portal);
    const result = inspect();
    await send("before", portal);
    await send("other", "other-login");
    await send("unmarked");
    expect(await inspect()).toEqual({ status: "busy" });
    await send("mine", portal);
    const capture = await result;
    if (capture.status !== "ready") throw new Error(capture.status);
    expect(capture).toMatchObject({
      omitted: false,
      timeZone: "UTC",
      asOf: today,
      originals: { mode: "none", refs: [] },
    });
    expect(capture.originals).not.toHaveProperty("reason");
    expect(capture.sections.map((section) => section.kind)).toEqual([
      "profile",
      "overview",
      "directory",
      "highlights",
      "clock",
      "pages",
    ]);
    expect(capture.sections.map((section) => section.text)).toEqual([
      profile,
      overview,
      directory,
      highlights,
      expect.any(String),
      pages,
    ]);
    for (const section of capture.sections)
      expect(
        section.kind === "pages" ? wire.at(-1)!.userMessage : wire.at(-1)!.systemPrompt,
      ).toContain(section.text);
    expect(JSON.stringify(capture)).not.toMatch(/Private|armed-portal|token:fixture/);
    expect(JSON.stringify(history)).not.toMatch(
      /owner profile|a summary|page hint|armed-portal|onDispatch/,
    );

    const omitted = inspect();
    await send("bare", portal, "Memory off. Explain this phrase.");
    expect(await omitted).toMatchObject({
      status: "ready",
      omitted: true,
      sections: [{ kind: "clock" }],
    });
  } finally {
    await service.dispose();
  }
});

it.each(["queue", "interrupt", "failed save"] as const)(
  "reserves the first new submission across conversations before a later save wins (%s)",
  async (mode) => {
    const release = Promise.withResolvers<void>();
    let slow = "";
    const { service, inspect, wire } = serviceFixture(async (id) => {
      if (id !== slow) return;
      await release.promise;
      if (mode === "failed save") throw new Error("Save failed");
    });
    try {
      const open = () => service.createSession(caller, { caller: owner, timeZone: "UTC" });
      slow = (await open()).sessionId;
      const fast = (await open()).sessionId;
      const pending = inspect();
      // Both requests enter before either chat lock grants admission. Even
      // the same client message ID in a second chat is a different turn.
      const first = service.submitMessage(
        caller,
        slow,
        {
          clientMessageId: "shared",
          text: "First question",
          mode: mode === "interrupt" ? "interrupt" : "queue",
        },
        owner,
        portal,
      );
      await service.submitMessage(
        caller,
        fast,
        { clientMessageId: "shared", text: "Memory off. Second question", mode: "queue" },
        owner,
        portal,
      );
      await vi.waitFor(() => expect(wire).toHaveLength(1));
      expect(wire[0]!.userMessage).toContain("Second question");
      release.resolve();
      if (mode === "failed save") {
        await expect(first).rejects.toThrow("Save failed");
        expect(await pending).toEqual({ status: "unavailable" });
      } else {
        await first;
        expect(await pending).toMatchObject({ status: "ready", omitted: false });
        expect(wire[1]!.userMessage).toContain("First question");
      }
    } finally {
      release.resolve();
      await service.dispose();
    }
  },
);

it("reserves the first arrival even when an older write already holds that chat's lock", async () => {
  const saving = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  let blocked = "";
  const { service, inspect, wire } = serviceFixture(async (id) => {
    if (id !== blocked) return;
    blocked = "";
    saving.resolve();
    await release.promise;
    // Roll back the unrelated write so it cannot join the inspected batch.
    throw new Error("Earlier save failed");
  });
  try {
    const open = () => service.createSession(caller, { caller: owner, timeZone: "UTC" });
    const slow = (await open()).sessionId;
    const fast = (await open()).sessionId;
    const submit = (id: string, clientMessageId: string, text: string) =>
      service.submitMessage(caller, id, { clientMessageId, text, mode: "queue" }, owner, portal);
    blocked = slow;
    const earlier = expect(submit(slow, "older", "Earlier question")).rejects.toThrow(
      "Earlier save failed",
    );
    await saving.promise;
    const pending = inspect();
    const first = submit(slow, "same", "First question");
    await submit(fast, "same", "Memory off. Second question");
    await vi.waitFor(() => expect(wire).toHaveLength(1));
    expect(wire[0]!.userMessage).toContain("Second question");
    release.resolve();
    await earlier;
    await first;
    expect(await pending).toMatchObject({ status: "ready", omitted: false });
    expect(wire[1]!.userMessage).toContain("First question");
  } finally {
    release.resolve();
    await service.dispose();
  }
});

it("keeps the queued inspection when Send now interrupts the previous turn", async () => {
  const running = Promise.withResolvers<AbortSignal | undefined>();
  const release = Promise.withResolvers<void>();
  const { service, inspect, wire } = serviceFixture(undefined, async (signal) => {
    running.resolve(signal);
    await release.promise;
  });
  try {
    const { sessionId } = await service.createSession(caller, { caller: owner, timeZone: "UTC" });
    const send = (clientMessageId: string, text: string) =>
      service.submitMessage(
        caller,
        sessionId,
        { clientMessageId, text, mode: "queue" },
        owner,
        portal,
      );
    await send("older", "Earlier question");
    const previous = await running.promise;
    const pending = inspect();
    await send("next", "Memory off. New question");
    await service.sendQueuedNow(caller, sessionId, ["next"], owner);
    expect(previous?.aborted).toBe(true);
    release.resolve();
    expect(await pending).toMatchObject({ status: "ready", omitted: true });
    expect(wire).toHaveLength(2);
    expect(wire[1]!.userMessage).toContain("New question");
  } finally {
    release.resolve();
    await service.dispose();
  }
});

function fixture() {
  const { state, reads } = settings();
  const inspector = new BrainTurnInspector();
  let authorized = true;
  const entry = {};
  const controller = new AbortController();
  const wait = () =>
    inspector.wait(
      portal,
      controller.signal,
      () => authorized,
      reads,
      (feature) => (feature === "tasks" ? state.tasks : state.brain),
    );
  const pending = wait();
  const start = (ids = ["message"]) => {
    inspector.admission(portal, entry, caller, "message")!("new");
    return inspector.start(entry, caller, ids, "UTC", () => true);
  };
  const guard = (): DispatchGuard => () => true;
  return {
    state,
    inspector,
    entry,
    pending,
    start,
    wait,
    controller,
    guard,
    revoke: () => {
      authorized = false;
    },
  };
}

it.each([
  { mode: "replaced", reason: "current_highlights" },
  { mode: "replaced", reason: "prior_citations" },
  { mode: "appended", reason: "prior_citations" },
] as const)(
  "reports the generation binding for $mode originals from $reason",
  async ({ mode, reason }) => {
    const { pending, start, guard } = fixture();
    const turn = start()!;
    const counted = guard();
    turn.bind(counted);
    turn.system({ asOf: today, clock: "count only" });
    const generated = guard();
    turn.bind(generated);
    turn.system({ asOf: today, view: overview + highlights, clock: "sent" });
    turn.system({ asOf: today, clock: "comparison only" });
    counted.onDispatch?.();
    const originals = { mode, reason, characters: 357, refs: ["source:book", "source:note"] };
    generated.onDispatch?.(originals);
    generated.onDispatch?.();
    const result = await pending;
    if (result.status !== "ready") throw new Error(result.status);
    expect(result.sections.map((section) => section.text)).toEqual(
      mode === "replaced" ? [overview, "sent"] : [overview, highlights, "sent"],
    );
    expect(result.originals).toEqual({ ...originals, truncated: false });
  },
);

it.each([
  "login",
  "erase",
  "settings",
  "brain",
  "tasks",
  "cancel",
  "interrupt",
  "abort",
  "oversize",
  "missing refs",
  "missing reason",
])("withdraws a pending inspection on %s", async (change) => {
  const { state, inspector, entry, pending, start, controller, guard, revoke } = fixture();
  const turn = start()!;
  const send = guard();
  turn.bind(send);
  turn.system({
    asOf: today,
    clock: "selected",
    profile: change === "oversize" ? "x".repeat(70000) : profile,
  });
  if (change === "login") revoke();
  if (change === "erase") state.erasures++;
  if (change === "settings") state.excluded.push("new");
  if (change === "brain") state.brain = false;
  if (change === "tasks") state.tasks = false;
  if (change === "abort") controller.abort();
  if (change === "cancel") inspector.cancel();
  if (change === "interrupt") inspector.interrupt(entry);
  if (change === "missing refs")
    send.onDispatch?.({ mode: "appended", characters: 200, reason: "prior_citations" });
  else if (change === "missing reason")
    send.onDispatch?.({ mode: "appended", characters: 200, refs: ["source:book"] });
  else send.onDispatch?.();
  expect(await pending).toEqual({ status: "unavailable" });
});

it("never inspects a combined submission", async () => {
  const { pending, start } = fixture();
  expect(start(["other", "message"])).toBeUndefined();
  expect(await pending).toEqual({ status: "unsupported" });
});

it.each(["checking", "queued"] as const)(
  "discards late acceptance and dispatch after eviction while %s",
  async (phase) => {
    const { pending, inspector, entry, wait, controller } = fixture();
    const receipt = inspector.admission(portal, entry, caller, "saving")!;
    if (phase === "queued") receipt("new");
    inspector.cancel(entry);
    expect(await pending).toEqual({ status: "unavailable" });
    const next = wait();
    receipt("new");
    expect(inspector.start(entry, caller, ["saving"], "UTC", () => true)).toBeUndefined();
    expect(inspector.admission(portal, entry, caller, "fresh")).toBeTypeOf("function");
    controller.abort();
    expect(await next).toEqual({ status: "unavailable" });
  },
);

it("never follows a delayed retry into a different chat or a later message", async () => {
  const { pending, inspector, entry } = fixture();
  const receipt = inspector.admission(portal, entry, caller, "old")!;
  // The original submission may start or finish before the retry takes its lock.
  expect(inspector.start(entry, caller, ["old"], "UTC", () => true)).toBeUndefined();
  inspector.settled(entry, ["old"]);
  expect(inspector.admission(portal, {}, caller, "new")).toBeUndefined();
  receipt("retry");
  expect(await pending).toEqual({ status: "unavailable" });
  expect(inspector.admission(portal, entry, caller, "later")).toBeUndefined();
});

it("does not revive an expired reservation after a late write for the same submission", async () => {
  vi.useFakeTimers();
  const { pending, inspector, entry, wait, controller } = fixture();
  const receipt = inspector.admission(portal, entry, caller, "delayed")!;
  await vi.advanceTimersByTimeAsync(120_000);
  expect(await pending).toEqual({ status: "timeout" });
  const next = wait();
  const retry = inspector.admission(portal, entry, caller, "delayed")!;
  receipt("new");
  expect(inspector.start(entry, caller, ["delayed"], "UTC", () => true)).toBeUndefined();
  retry("retry");
  expect(inspector.admission(portal, entry, caller, "fresh")).toBeTypeOf("function");
  controller.abort();
  expect(await next).toEqual({ status: "unavailable" });
});

it("expires on wall time even if dispatch resumes before the timer can fire", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(today);
  const { pending, start, guard } = fixture();
  const turn = start()!;
  const admitted = guard();
  turn.bind(admitted);
  turn.system({ asOf: today, clock: "staged before suspension" });
  // Move the wall clock only, leaving the queued timeout unprocessed.
  vi.setSystemTime(today + 120_000);
  admitted.onDispatch?.();
  expect(await pending).toEqual({ status: "timeout" });
});

it("keeps staged context private and cannot bind an old submission after an authorization change", async () => {
  const { pending, inspector, start, guard, state, wait, controller } = fixture();
  const turn = start()!;
  turn.bind(guard());
  turn.system({ asOf: today, clock: "private clock", profile });
  expect(JSON.stringify(inspector)).toBe("{}");
  state.erasures++;
  const next = wait();
  expect(await pending).toEqual({ status: "unavailable" });
  turn.bind(guard());
  expect(inspector.admission(portal, {}, caller, "fresh")).toBeTypeOf("function");
  controller.abort();
  expect(await next).toEqual({ status: "unavailable" });
});

it("expires the partial binding and never lets a delayed callback consume another inspection", async () => {
  vi.useFakeTimers();
  const { pending, start, guard, wait, controller } = fixture();
  const turn = start()!;
  const old = guard();
  turn.bind(old);
  turn.system({ asOf: today, clock: "old" });
  await vi.advanceTimersByTimeAsync(120_000);
  expect(await pending).toEqual({ status: "timeout" });
  const next = wait();
  old.onDispatch?.();
  controller.abort();
  expect(await next).toEqual({ status: "unavailable" });
});
