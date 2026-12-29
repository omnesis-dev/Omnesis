// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import "./synth-env.js";
import { afterAll, beforeAll, it, expect } from "vitest";
import { BrainBench, waitFor } from "./brain-bench/index.js";

// Capture what arrives at the ordinary interactive model before a tool is
// called. None of the prompts mention a task, a date or a maintained page.
const greeting = "Which language should we practice";
const sunday = "2026-11-01";
const monday = "2026-11-02";
const draft = "Bring the cedar stencil";
const revised = "Bring the copper stencil";
const later = "Collect the silver ribbon";
let bench: BrainBench;
let sessionId: string;
beforeAll(async () => {
  bench = await BrainBench.start({
    experimental: true,
    universe: "e2e-minimal",
    syncSources: false,
    clock: "virtual",
    initialClockMs: Date.parse(sunday + "T23:58:00Z"),
    labFeatures: { brain: true, tasks: true, watches: false },
    brain: { bootstrap: { enabled: false }, workerConcurrency: 1 },
    agent: {
      behaviors: [
        { messageContains: greeting, plan: { calls: [], finalText: "Let's practice Italian." } },
      ],
    },
  });
}, 240_000);
afterAll(async () => {
  await bench?.destroy();
}, 60_000);

async function ask(tag: string) {
  const text = greeting + "? " + tag;
  await bench.harness.gatewayJson(`/agent/sessions/${sessionId}/messages`, {
    method: "POST",
    body: JSON.stringify({ text }),
  });
  const request = await waitFor(
    tag,
    async () => {
      const call = bench.conversationCalls.find((c) => c.context.message.includes(text));
      if (!call) return null;
      const { busy } = await bench.harness.gatewayJson<{ busy: boolean }>(
        `/agent/sessions/${sessionId}/controls`,
      );
      return busy ? null : call;
    },
    60_000,
  );
  expect(request.emitted.kind).toBe("final");
  const { systemPrompt, history } = request.context;
  const previous = JSON.stringify(history.filter((m) => m.role !== "system"));
  for (const marker of [draft, revised, later]) expect(previous).not.toContain(marker);
  return systemPrompt;
}

it("refreshes the same conversation on edit, local day and week, completion and Brain opt-out", async () => {
  const create = async (title: string, date: string) => {
    const { task } = await bench.harness.gatewayJson<{ task: { id: string } }>("/tasks", {
      method: "POST",
      body: JSON.stringify({ title, deadline: { type: "by", date } }),
    });
    return task.id;
  };
  const update = (id: string, body: Record<string, string>) =>
    bench.harness.gatewayJson(`/tasks/${id}/actions`, {
      method: "POST",
      body: JSON.stringify(body),
    });
  const first = await create(draft, sunday);
  const next = await create(later, monday);
  ({ sessionId } = await bench.harness.gatewayJson<{ sessionId: string }>("/agent/sessions", {
    method: "POST",
    body: JSON.stringify({ timeZone: "UTC" }),
  }));
  const initial = await ask("first");
  expect(initial).toContain(draft);
  expect(initial).toContain("loop:" + first);
  expect(initial).not.toContain(later);
  // A one-turn request to use only the supplied material must suppress
  // even an eligible task. The next turn still gets the live version.
  const bare = await ask("Only use this message.");
  expect(bare).not.toContain(draft);
  expect(bare).not.toContain("loop:" + first);
  expect(bare).not.toContain("## Brain highlights");
  await update(first, { action: "edit", title: revised });
  const second = await ask("second");
  expect(second).toContain(revised);
  expect(second).not.toContain(draft);

  await bench.clock.set(Date.parse(monday + "T00:01:00Z"));
  const third = await ask("third");
  expect(third).toContain(later);
  expect(third).toContain("loop:" + next);
  expect(third).not.toContain(revised);
  expect(third).not.toContain(draft);
  async function resume(timeZone: string) {
    await bench.harness.gatewayJson("/agent/sessions", {
      method: "POST",
      body: JSON.stringify({ resumeFromId: sessionId, timeZone }),
    });
  }
  await resume("America/Los_Angeles");
  const west = await ask("west");
  expect(west).toContain(revised);
  expect(west).not.toContain(later);
  await resume("UTC");
  expect(await ask("home")).toContain(later);
  await update(next, { action: "complete" });
  expect(await ask("fourth")).not.toContain(later);

  await create(draft, monday);
  expect(await ask("fifth")).toContain(draft);
  await bench.harness.gatewayJson("/admin/lab/brain", {
    method: "PUT",
    body: JSON.stringify({ enabled: false }),
  });
  const after = await ask("sixth");
  expect(after).not.toContain(draft);
  expect(after).not.toContain("## Brain highlights");
  expect(bench.conversationCalls.filter((c) => c.context.message.includes(greeting))).toHaveLength(
    9,
  );
}, 180_000);
