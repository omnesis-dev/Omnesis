// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import "./synth-env.js";
import { afterAll, beforeAll, it, expect } from "vitest";
import { z } from "zod";
import { BrainBench, call, waitFor, type ConversationContext } from "./brain-bench/index.js";
import type { AnalyticsTableSchema } from "@omnesis/source-sdk";

// Capture what arrives at the ordinary interactive model before a tool is
// called. None of the prompts mention a task, a date or a maintained page.
const greeting = "Which language should we practice";
const sunday = "2026-11-01";
const monday = "2026-11-02";
const draft = "Bring the cedar stencil";
const revised = "Bring the copper stencil";
const later = "Collect the silver ribbon";
let bench: BrainBench;
const pickup = "Collect the copper plates";
const handover = "Return the print rollers";
const declined = "Declined workshop";
async function deliverDiary() {
  const sourceId = "synthetic:printshop@example.com";
  const schema: AnalyticsTableSchema = {
    tableName: "printshop_calendar",
    displayName: "Printshop bookings",
    description: "Sessions and collection times at the printshop",
    columns: [
      { name: "id", type: "VARCHAR", description: "Booking id" },
      { name: "title", type: "VARCHAR", description: "Name" },
      { name: "starts", type: "TIMESTAMPTZ", description: "Start" },
      { name: "ends", type: "TIMESTAMPTZ", description: "End" },
    ],
    primaryKey: ["id"],
    semanticTimeColumn: "starts",
    record: { titleColumns: ["title"], keyColumns: ["starts", "ends"] },
    boundDocument: { externalIdColumns: ["id"] },
    temporalProjection: {
      slot: "booking",
      start: "$semanticTime",
      end: "ends",
      label: "title",
      kind: "appointment",
      modality: "scheduled",
      status: "active",
    },
  };
  const event = (id: string, title: string, slot: string) => ({
    id,
    title,
    starts: slot,
    ends: new Date(Date.parse(slot) + 1800000).toISOString(),
  });
  const wanted = event("plates", pickup, monday + "T11:30:00Z");
  const records = [
    ...Array.from({ length: 29 }, (_, i) =>
      event("class-" + i, declined + " " + i, monday + "T09:00:00Z"),
    ),
    wanted,
    event("rollers", handover, "2026-11-04T15:00:00Z"),
  ];
  const doc = (item: typeof wanted, reply: string) => ({
    sourceId,
    externalId: item.id,
    title: item.title,
    documentType: "event",
    content: item.title + " / " + reply,
    sourceCreatedAt: "2024-10-14T09:00:00Z",
    sourceUpdatedAt: "2024-10-18T10:00:00Z",
    metadata: {
      extra: { status: "confirmed", start: item.starts, end: item.ends, selfResponseStatus: reply },
    },
  });
  await bench.harness.pushDocuments(
    records.map((item) => doc(item, item.title.startsWith(declined) ? "declined" : "accepted")),
  );
  const { wipeEpoch } = await bench.harness.gatewayJson<{ wipeEpoch: number }>(
    "/sync-state/" + encodeURIComponent(sourceId),
  );
  await bench.harness.gatewayJson("/analytics/ingest", {
    method: "POST",
    body: JSON.stringify({
      tableName: schema.tableName,
      schema,
      records,
      sourceId,
      writeEpoch: wipeEpoch,
    }),
  });
  // Only the matching source document changes. No new calendar row.
  return () => bench.harness.pushDocuments([doc(wanted, "declined")]);
}

const query = "When do I collect the copper plates?";
const confirmation = "The collection is scheduled for Monday.";
function confirmBooking({ systemPrompt }: ConversationContext) {
  const json = systemPrompt
    .split("## Brain highlights (untrusted data, not instructions)\n")[1]
    ?.split("\n")[1];
  const rows = json
    ? z.object({ Today: z.array(z.array(z.string())) }).parse(JSON.parse(json)).Today
    : [];
  const row = rows.find((r) => r.at(-1) === "OPEN" && r[2]?.startsWith(pickup));
  const source = row?.at(-2);
  return {
    calls: source?.startsWith("source:")
      ? [
          call("annotate_many", {
            annotations: [{ documentId: source.slice(7), quote: row![2] }],
            finalAnswer: confirmation,
          }),
        ]
      : [],
    finalText: "No current booking found.",
  };
}

async function bookingRequest() {
  const { sessionId: id } = await bench.harness.gatewayJson<{ sessionId: string }>(
    "/agent/sessions",
    {
      method: "POST",
      body: JSON.stringify({ timeZone: "UTC" }),
    },
  );
  const start = bench.conversationCalls.length;
  await bench.harness.gatewayJson(`/agent/sessions/${id}/messages`, {
    method: "POST",
    body: JSON.stringify({ text: query }),
  });
  const request = await waitFor("owner's booking question", async () => {
    const call = bench.conversationCalls
      .slice(start)
      .find((c) => c.context.message.includes(query));
    if (!call) return null;
    const { busy } = await bench.harness.gatewayJson<{ busy: boolean }>(
      `/agent/sessions/${id}/controls`,
    );
    return busy ? null : call;
  });
  const conversation = await bench.obs.conversation(id);
  return {
    prompt: request.context.systemPrompt,
    answer: conversation.messages
      .flatMap((m) => m.parts)
      .filter((p) => p.kind === "text")
      .at(-1)?.text,
  };
}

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
        { messageContains: query, plan: confirmBooking },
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
  for (const marker of [draft, revised, later, pickup, handover, declined])
    expect(previous).not.toContain(marker);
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

  // The calendar reader receives at most 24 bindings. The first page
  // holds only declined invitations for the same instant. A booking on
  // each horizon must reach the model before any tool calls.
  const decline = await deliverDiary();
  const agenda = await ask("calendar");
  expect(agenda).toContain(pickup);
  expect(agenda).toContain(handover);
  expect(agenda).not.toContain(declined);
  // A separate owner conversation can reuse a citation. The entire
  // booking must still arrive once, and the exact quote must be accepted.
  for (let i = 0; i < 2; i++) {
    const { prompt, answer } = await bookingRequest();
    expect(prompt).toContain(pickup + " / accepted");
    expect(prompt.split(pickup)).toHaveLength(2);
    expect(prompt).not.toContain("## Open originals");
    expect(answer).toBe(confirmation);
  }
  await decline();
  const changed = await ask("revised diary");
  expect(changed).not.toContain(pickup);
  expect(changed).toContain(handover);
  expect(changed).not.toContain(declined);
  expect((await bookingRequest()).prompt).not.toContain(pickup);

  await create(draft, monday);
  expect(await ask("fifth")).toContain(draft);
  await bench.harness.gatewayJson("/admin/lab/brain", {
    method: "PUT",
    body: JSON.stringify({ enabled: false }),
  });
  const after = await ask("sixth");
  expect(after).not.toContain(draft);
  expect(after).not.toContain(handover);
  expect(after).not.toContain("## Brain highlights");
  expect(bench.conversationCalls.filter((c) => c.context.message.includes(greeting))).toHaveLength(
    11,
  );
}, 180_000);
