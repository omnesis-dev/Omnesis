// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, it } from "vitest";
import { watchDslSchema } from "../dsl/schema.js";
import { Ontology } from "../ontology/snapshot.js";
import { WatchEngine } from "./engine.js";
import { silencePlans, type SilencePort, type SilenceSubject } from "./silence.js";
import { WatchStateStore } from "./state.js";
import type { AnalyticsPort } from "./engine.js";
import type { JournalEvent } from "../journal/event.js";

const ontology = Ontology.parse({
  fingerprint: "silence",
  sources: [],
  analyticsTables: [
    {
      tableName: "daily_steps",
      displayName: "Daily steps",
      description: "Steps per day",
      columns: [
        { name: "day", type: "DATE", description: "The day" },
        { name: "steps", type: "INTEGER", description: "Steps walked" },
      ],
      primaryKey: ["day"],
      semanticTimeColumn: "day",
    },
  ],
  people: [],
});

const key = { thread: ".thread" };
const mail = (id: string, event: string) => ({
  id,
  type: "source.document_event",
  filter: { source: "gmail", event: [event] },
  output_map: { thread: "$e.title" },
});

function noReply(extra: object = {}, wait: object = {}) {
  return {
    name: "no-reply",
    firing_policy: "stays_active",
    ontology_fingerprint: "silence",
    nodes: [
      mail("sent", "created"),
      mail("reply", "updated"),
      {
        id: "quiet",
        type: "stateful.wait",
        inputs: { sent: { role: "arm", key }, reply: { role: "cancel", key } },
        duration: "2 hours",
        on_collision: "reset",
        ...wait,
      },
    ],
    sink: { input: "quiet" },
    ...extra,
  };
}

const waitOn = (cancel: string) => ({
  id: "quiet",
  type: "stateful.wait",
  inputs: { sent: { role: "arm", key }, [cancel]: { role: "cancel", key } },
  duration: "2 hours",
  on_collision: "reset",
});

const at = (hour: number) => new Date(Date.UTC(2028, 0, 10, hour)).toISOString();
const ms = (hour: number) => Date.parse(at(hour));

let nextSeq = 0;
function event(op: "created" | "updated", thread: string, happened: number, seen = happened) {
  nextSeq += 1;
  return {
    seq: nextSeq,
    kind: "doc.event",
    occurredAt: at(happened),
    observedAt: at(seen),
    payload: {
      op,
      docId: `doc-${nextSeq}`,
      sourceId: "gmail",
      providerId: "google",
      documentType: "email",
      title: thread,
      semanticTime: at(happened),
      contentChanged: true,
      changedFields: [],
      metadata: {},
      people: [],
    },
  } as unknown as JournalEvent;
}

/** A host whose one mail source has been heard from through `hour`. */
function heardThrough(hour: number | null, asked: SilenceSubject[][] = []): SilencePort {
  return {
    established: (subjects, throughMs) => {
      asked.push([...subjects]);
      return hour !== null && ms(hour) >= throughMs
        ? { established: true }
        : { established: false, waitingOn: ["gmail:work"] };
    },
  };
}

function host(definition: object, analytics?: AnalyticsPort) {
  const store = new WatchStateStore();
  const watch = watchDslSchema.parse({ watch: definition }).watch;
  const pass = async (journal: JournalEvent[], now: number, silence?: SilencePort) => {
    const engine = new WatchEngine({
      watch,
      watchId: "w",
      ontology,
      journal,
      timeReachedMs: ms(now),
      analytics: analytics ?? { query: () => Promise.resolve({ rows: [], columns: [] }) },
      judge: { judge: () => ({ fired: true, output: {} }) },
      recall: { score: () => 0 },
      store,
      ...(silence ? { silence } : {}),
    });
    const trace = await engine.run();
    return { fired: trace.firings.map((f) => f.firedAt), holds: engine.holds, ended: trace.ended };
  };
  return { store, pass };
}

describe("a deadline that means nothing arrived", () => {
  it("fires on the clock when the host offers no evidence", async () => {
    const { pass } = host(noReply());
    expect((await pass([event("created", "a", 9)], 12)).fired).toEqual([at(11)]);
  });

  it("fires once the source has been heard from past the deadline", async () => {
    const { pass } = host(noReply());
    const result = await pass([event("created", "a", 9)], 12, heardThrough(11));
    expect(result.fired).toEqual([at(11)]);
    expect(result.holds).toEqual([]);
  });

  it("holds for as long as the source stays silent, then fires late and once", async () => {
    const { pass } = host(noReply());
    const first = await pass([event("created", "a", 9)], 12, heardThrough(10));
    expect(first.fired).toEqual([]);
    expect(first.holds).toEqual([
      { nodeId: "quiet", key: { thread: "a" }, dueAtMs: ms(11), waitingOn: ["gmail:work"] },
    ]);
    expect((await pass([], 24 * 30, heardThrough(10))).fired).toEqual([]);
    expect((await pass([], 24 * 30, heardThrough(24 * 30))).fired).toEqual([at(11)]);
    expect((await pass([], 24 * 30, heardThrough(24 * 30))).fired).toEqual([]);
  });

  it("stays quiet when a reply sent in time is synced after the deadline", async () => {
    const { pass } = host(noReply());
    await pass([event("created", "a", 9)], 12, heardThrough(10));
    const result = await pass([event("updated", "a", 10, 20)], 21, heardThrough(20));
    expect(result).toMatchObject({ fired: [], holds: [] });
  });

  it("still fires when the reply was sent after the deadline", async () => {
    const { pass } = host(noReply());
    await pass([event("created", "a", 9)], 12, heardThrough(10));
    const result = await pass([event("updated", "a", 15, 20)], 21, heardThrough(20));
    expect(result.fired).toEqual([at(11)]);
  });

  it("does not let unrelated later traffic settle the deadline", async () => {
    const { pass } = host(noReply());
    const journal = [event("created", "a", 9), event("updated", "z", 14)];
    expect((await pass(journal, 15, heardThrough(10))).fired).toEqual([]);
  });

  it("decides a backlog only at its end", async () => {
    const { pass } = host(noReply());
    const journal = [
      event("created", "a", 9),
      event("updated", "z", 14),
      event("updated", "a", 10, 14),
    ];
    expect((await pass(journal, 15, heardThrough(15))).fired).toEqual([]);
  });

  it.each(["reset", "ignore"])(
    "owes a held deadline alongside a new one on the same key (%s)",
    async (on_collision) => {
      const { pass } = host(noReply({}, { on_collision }));
      await pass([event("created", "a", 9)], 12, heardThrough(10));
      await pass([event("created", "a", 13)], 14, heardThrough(10));
      expect((await pass([], 16, heardThrough(16))).fired).toEqual([at(11), at(15)]);
    },
  );

  it("keeps a deadline owed past the watch's horizon, and starts nothing new", async () => {
    const { pass, store } = host(noReply({ expires_at: at(12) }));
    await pass([event("created", "a", 9)], 13, heardThrough(10));
    const held = await pass([event("created", "b", 14)], 20, heardThrough(10));
    expect(held.ended).toBeUndefined();
    expect(store.isActive("w")).toBe(true);
    const settled = await pass([], 21, heardThrough(21));
    expect(settled.fired).toEqual([at(11)]);
    expect(store.isActive("w")).toBe(false);
  });

  it("asks about whatever could cancel, and not about what armed it", async () => {
    const asked: SilenceSubject[][] = [];
    const { pass } = host(noReply());
    await pass([event("created", "a", 9)], 12, heardThrough(11, asked));
    expect(asked[0]).toEqual([
      {
        kind: "documents",
        filter: expect.objectContaining({ event: ["updated"] }),
        needsIndex: false,
      },
    ]);
  });

  it("fires a reminder nothing can cancel on the clock", async () => {
    const plain = noReply({}, { inputs: { sent: { role: "arm", key } } });
    plain.nodes.splice(1, 1);
    const { pass } = host(plain);
    expect((await pass([event("created", "a", 9)], 12, heardThrough(null))).fired).toEqual([
      at(11),
    ]);
  });
});

describe("a schedule that reads data", () => {
  const check = (query: string) => ({
    name: "steps",
    firing_policy: "stays_active",
    ontology_fingerprint: "silence",
    nodes: [
      { id: "nightly", type: "source.time", recurring: "0 22 * * *" },
      { id: "low", type: "sql", inputs: { nightly: { role: "arm" } }, query },
    ],
    sink: { input: "low" },
  });

  it("waits for the table's sources and evaluates as of the day it was about", async () => {
    const days: unknown[] = [];
    const { pass } = host(check("SELECT sum(steps) < 5000 AS fires FROM daily_steps"), {
      query: (_sql, values) => {
        days.push(values?.$today);
        return Promise.resolve({ columns: ["fires"], rows: [{ fires: true }] });
      },
    });
    await pass([], 20, heardThrough(null));
    const held = await pass([event("created", "a", 40)], 41, heardThrough(20));
    expect(held.fired).toEqual([]);
    expect(days).toEqual([]);
    expect((await pass([], 42, heardThrough(41))).fired).toEqual([at(22)]);
    expect(days).toEqual(["2028-01-10"]);
  });

  it("sends a digest that always speaks on time", async () => {
    const { pass } = host(check("SELECT true AS fires, sum(steps) AS n FROM daily_steps"), {
      query: () => Promise.resolve({ columns: ["fires"], rows: [{ fires: true }] }),
    });
    await pass([], 20, heardThrough(null));
    expect((await pass([], 23, heardThrough(null))).fired).toEqual([at(22)]);
  });
});

describe("a query that polls", () => {
  const nothingYet: AnalyticsPort = {
    query: () => Promise.resolve({ columns: ["fires"], rows: [{ fires: false }] }),
  };
  const poll = (extra: object) => ({
    id: "count",
    type: "sql",
    inputs: { sent: { role: "arm", key } },
    query: "SELECT count(*) > 100 AS fires FROM daily_steps",
    timer: "1 hour",
    ...extra,
  });

  it.each(["infinite", "12 hours"])(
    "cancels a wait without holding it past its deadline (%s)",
    async (deadline) => {
      const { pass } = host(
        noReply({ nodes: [mail("sent", "created"), poll({ deadline }), waitOn("count")] }),
        nothingYet,
      );
      await pass([event("created", "a", 8)], 9, heardThrough(9));
      expect((await pass([], 10, heardThrough(9))).fired).toEqual([]);
      expect((await pass([], 11, heardThrough(11))).fired).toEqual([at(10)]);
    },
  );

  // Judgements that accumulate drain one boundary at a time, and a boundary
  // that belongs to a held instance never clears.
  it("does not spin on the end of an instance that is waiting", async () => {
    const watch = {
      ...noReply(),
      nodes: [
        mail("sent", "created"),
        poll({ deadline: "3 hours" }),
        {
          id: "judge",
          type: "llm",
          inputs: { sent: { role: "arm", key } },
          mode: "judge",
          proposition: "It is urgent",
          output_schema: { why: "string" },
          on_collision: "accumulate",
          deadline: "1 day",
        },
      ],
      sink: { input: "judge" },
    };
    const { pass } = host(watch, nothingYet);
    await pass([event("created", "a", 8)], 8, heardThrough(8));
    // Before the head an ordinary event past the end must be read through.
    const held = await pass([event("created", "b", 14)], 15, heardThrough(null));
    expect(held.holds.map((hold) => hold.nodeId)).toContain("count");
    expect((await pass([], 20, heardThrough(20))).holds).toEqual([]);
  });
});

describe("silencePlans", () => {
  it("follows a cancel back through the nodes that decide it", () => {
    const watch = watchDslSchema.parse({
      watch: {
        ...noReply(),
        nodes: [
          mail("sent", "created"),
          mail("reply", "updated"),
          {
            id: "really",
            type: "llm",
            mode: "judge",
            inputs: { reply: { role: "arm", key } },
            proposition: "the message answers the question",
            output_schema: { why: "string" },
          },
          {
            id: "quiet",
            type: "stateful.wait",
            inputs: { sent: { role: "arm", key }, really: { role: "cancel", key } },
            duration: "2 hours",
            on_collision: "reset",
          },
        ],
      },
    }).watch;
    const plan = silencePlans(watch, []).get("quiet");
    expect(plan?.subjects).toHaveLength(1);
    expect([...(plan?.weighing ?? [])].sort()).toEqual(["really", "reply"]);
  });
});
