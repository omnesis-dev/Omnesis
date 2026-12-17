// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { watchDslSchema } from "../dsl/schema.js";
import { loadOntology } from "../universe/paths.js";
import { validateWatch } from "../validator/validate.js";
import { WatchEngine } from "./engine.js";
import { WatchStateStore } from "./state.js";
import type { JournalEvent } from "../journal/event.js";

const ontology = loadOntology();
const booking = {
  id: "booking",
  type: "source.document_event",
  filter: { source: "gmail", documentType: "email", event: ["created"] },
  output_map: { order_id: "$e.metadata.extra.threadId", due_at: "$e.title" },
};
const cancelled = {
  id: "cancelled",
  type: "source.document_event",
  filter: { source: "gmail", documentType: "email", event: ["updated"] },
  output_map: { order_id: "$e.metadata.extra.threadId" },
};
const key = { order_id: ".order_id" };
const inputs = { booking: { role: "arm", key }, cancelled: { role: "cancel", key } };
const due = { timestamp: ".due_at" };
const defaultWait = { until: { ...due, before: "1 hour" } };

function plan(settings: object = defaultWait, source = booking) {
  return {
    watch: {
      name: "booking-reminder",
      firing_policy: "stays_active",
      ontology_fingerprint: ontology.fingerprint,
      nodes: [
        source,
        cancelled,
        { id: "remind", type: "stateful.wait", inputs, on_collision: "reset", ...settings },
      ],
      sink: { input: "remind" },
    },
  };
}

function at(hour: number) {
  return new Date(Date.UTC(2028, 0, 10, hour)).toISOString();
}

function event(
  seq: number,
  hour: number,
  order: string,
  deadline: string | null,
  observed = hour,
): JournalEvent {
  return {
    seq,
    kind: "doc.event",
    occurredAt: at(hour),
    observedAt: at(observed),
    payload: {
      op: deadline === null ? "updated" : "created",
      docId: `doc-${seq}`,
      sourceId: "gmail",
      providerId: "google",
      documentType: "email",
      title: deadline ?? "Cancelled",
      semanticTime: at(hour),
      contentChanged: true,
      changedFields: [],
      metadata: { extra: { threadId: order } },
      people: [],
    },
  };
}

async function run(
  journal: JournalEvent[],
  through = 23,
  settings: object = defaultWait,
  path?: string,
) {
  return execute(plan(settings), journal, through, path);
}

async function execute(raw: unknown, journal: JournalEvent[], through: number, path?: string) {
  const result = validateWatch(raw, ontology);
  expect(result.valid, JSON.stringify(result.diagnostics)).toBe(true);
  const store = new WatchStateStore(path);
  try {
    return await new WatchEngine({
      watchId: "bookings",
      watch: watchDslSchema.parse(raw).watch,
      ontology,
      journal,
      timeReachedMs: Date.parse(at(through)),
      analytics: { query: () => Promise.resolve({ rows: [], columns: [] }) },
      judge: { judge: () => ({ fired: true, output: { due_at: at(19) } }) },
      recall: { score: () => 0 },
      store,
    }).run();
  } finally {
    store.close();
  }
}

describe("wait validation", () => {
  it.each([
    {},
    { ...defaultWait, duration: "3 hours" },
    { until: { ...due, before: "1 hour", after: "3 minutes" } },
    { until: { ...due, before: "2 business_days" } },
    { until: { ...due, after: "1 month" } },
    { until: { ...due, after: "0.0001 seconds" } },
    { until: { ...due, before: "9999999999999999999 days" } },
    { until: { timestamp: ".missing" } },
    { ...defaultWait, inputs: { ...inputs, cancelled: { role: "arm", key } } },
  ])("rejects invalid schedule %j", (settings) => {
    const result = validateWatch(plan(settings), ontology);
    expect(result.diagnostics.map((d) => d.code)).toContain("WAIT_DEADLINE_INVALID");
  });

  it("accepts a timestamp and rejects a boolean from the same arm", () => {
    const source = (field: string) => ({
      ...booking,
      output_map: { ...booking.output_map, due_at: field },
    });
    expect(validateWatch(plan(defaultWait, source("$e.semanticTime")), ontology).valid).toBe(true);
    expect(validateWatch(plan(defaultWait, source("$e.contentChanged")), ontology).valid).toBe(
      false,
    );
  });
});

describe("waiting on an upstream instant", () => {
  it("arms on the typed output of a scripted judge and keeps its source evidence", async () => {
    const terms = {
      id: "terms",
      type: "llm",
      mode: "judge",
      deadline: "2 hours",
      on_collision: "reset",
      inputs: { booking: { role: "arm" } },
      proposition: "The notice confirms the order deadline.",
      output_schema: { due_at: "timestamp" },
      output_map: { order_id: "$n.booking.order_id", due_at: "due_at" },
    };
    const candidate = plan({
      ...defaultWait,
      inputs: { terms: inputs.booking, cancelled: inputs.cancelled },
    });
    const watch = { ...candidate.watch, nodes: [...candidate.watch.nodes, terms] };
    const result = await execute({ watch }, [event(1, 9, "b", "Confirmed for this evening")], 22);
    expect(result.firings).toMatchObject([
      { firedAt: at(18), documentIds: ["doc-1"], payload: { order_id: "b", due_at: at(19) } },
    ]);
  });

  it("accepts an amendment exactly at the old deadline", async () => {
    const result = await run([event(1, 8, "a", at(12)), event(2, 11, "a", at(15))]);
    expect(result.firings).toMatchObject([{ firedAt: at(14), documentIds: ["doc-2"] }]);
  });

  it("preserves ignore and bounded spawn semantics", async () => {
    const events = [event(1, 8, "a", at(12)), event(2, 9, "a", at(15)), event(3, 10, "a", at(18))];
    const first = await run(events, 22, { ...defaultWait, on_collision: "ignore" });
    expect(first.firings.map((f) => f.firedAt)).toEqual([at(11)]);
    const candidate = plan({
      ...defaultWait,
      inputs: { booking: inputs.booking },
      on_collision: "spawn",
      max_live_instances: 2,
    });
    candidate.watch.nodes = candidate.watch.nodes.filter((node) => node.id !== "cancelled");
    const parallel = await execute(candidate, events, 22);
    expect(parallel.firings.map((f) => f.firedAt)).toEqual([at(11), at(14)]);
  });

  it("replaces a single deadline, preserves independent keys and the amendment's provenance across restart", async () => {
    const path = join(tmpdir(), `omnesis-test-${randomUUID()}.db`);
    const events = [event(1, 8, "a", at(12)), event(2, 9, "b", at(13)), event(3, 10, "a", at(16))];
    try {
      expect((await run(events, 11, defaultWait, path)).firings).toHaveLength(0);
      const next = await run(events, 17, defaultWait, path);
      expect(next.firings).toMatchObject([
        { firedAt: at(12), payload: { order_id: "b" }, documentIds: ["doc-2"] },
        { firedAt: at(15), payload: { order_id: "a", due_at: at(16) }, documentIds: ["doc-3"] },
      ]);
      expect((await run(events, 22, defaultWait, path)).firings).toHaveLength(0);
    } finally {
      rmSync(path, { force: true });
    }
  });

  it("honours a cancellation at the due instant and leaves the other key alone", async () => {
    const result = await run([
      event(1, 8, "a", at(12)),
      event(2, 9, "b", at(12)),
      event(3, 11, "a", null),
    ]);
    expect(result.firings).toMatchObject([{ firedAt: at(11), payload: { order_id: "b" } }]);
  });

  it("ignores an older amendment and cancellation received after a newer revision", async () => {
    const result = await run([
      event(1, 10, "a", at(18)),
      event(2, 8, "a", at(13), 11),
      event(3, 9, "a", null, 12),
    ]);
    expect(result.firings).toMatchObject([{ firedAt: at(17), documentIds: ["doc-1"] }]);
  });

  it("uses the supplied offset even across a UTC date boundary, and applies an elapsed delay", async () => {
    const result = await run([event(1, 8, "a", "2028-01-11T00:00:00+06:00")], 22, {
      until: { ...due, after: "30 minutes" },
    });
    expect(result.firings).toMatchObject([{ firedAt: "2028-01-10T18:30:00.000Z" }]);
  });

  it("lets a cancellation in the same batch win even when the booking is dated in the future", async () => {
    const result = await run([event(1, 18, "a", at(13), 8), event(2, 9, "a", null)]);
    expect(result.firings).toHaveLength(0);
    expect(result.records.map((r) => r.transition)).toContain("cancelled");
  });

  it("a future-dated arrival for another key cannot sweep a timer before a cancellation", async () => {
    const result = await run([
      event(1, 8, "a", at(13)),
      event(2, 18, "b", at(16), 9),
      event(3, 12, "a", null),
    ]);
    expect(result.firings).toMatchObject([{ firedAt: at(15), documentIds: ["doc-2"] }]);
  });

  it("can schedule a reminder before the date of a future-dated event", async () => {
    const result = await run([event(1, 18, "a", at(13), 8)], 12);
    expect(result.firings).toMatchObject([{ firedAt: at(12) }]);
  });

  it("quarantines unzoned, invalid and missing deadlines without disarming a valid one", async () => {
    const result = await run([
      event(1, 8, "a", at(15)),
      event(2, 9, "a", "2028-01-10T12:00:00"),
      event(3, 10, "a", "2028-02-30T12:00:00Z"),
      event(4, 11, "a", ""),
    ]);
    expect(result.records.filter((record) => record.transition === "quarantined")).toHaveLength(3);
    expect(result.firings).toMatchObject([{ firedAt: at(14), documentIds: ["doc-1"] }]);
  });

  it("retires a replaced reminder that is already past on arrival and can opt into catch-up", async () => {
    const events = [event(1, 8, "a", at(18)), event(2, 9, "a", at(12), 14)];
    const result = await run(events);
    expect(result.firings).toHaveLength(0);
    expect(result.records.map((r) => r.transition)).toContain("expired");
    const late = await run(events, 23, { until: { ...due, if_past: "fire_now" } });
    expect(late.firings).toMatchObject([{ firedAt: at(14), documentIds: ["doc-2"] }]);
  });
});
