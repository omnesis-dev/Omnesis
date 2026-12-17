// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, it } from "vitest";

import { watchDslSchema } from "../dsl/schema.js";
import { behaviourOf } from "../eval/score.js";
import { Ontology } from "../ontology/snapshot.js";
import { validateWatch } from "../validator/validate.js";
import { WatchEngine } from "./engine.js";
import {
  CountingJudge,
  ScriptedJudge,
  type JudgeProvider,
  type JudgeRequest,
  type JudgeVerdict,
} from "./providers.js";
import { loadWatch } from "./run.js";
import { WatchStateStore } from "./state.js";

const ontology = Ontology.parse({
  fingerprint: "decisions",
  sources: [],
  analyticsTables: [],
  people: [],
});
const START = Date.parse("2026-03-01T08:59:00Z");
const TICK = START + 60_000;

function plan(options: Record<string, unknown> = {}, review = false, recurring = "0 9 * * *") {
  return {
    watch: {
      name: "review",
      firing_policy: "stays_active",
      ontology_fingerprint: "decisions",
      nodes: [
        { id: "tick", type: "source.time", recurring, output_map: { at: "$e.dueAt" } },
        {
          id: "score",
          type: "decision",
          inputs: { tick: { role: "arm" } },
          question: "Is this a good time for a review?",
          labels: ["ready", "later"],
          fire_when: "ready >= 0.8 AND ready > later",
          ...options,
        },
        ...(review
          ? [
              {
                id: "review",
                type: "llm",
                mode: "judge",
                inputs: { score: { role: "arm" } },
                proposition: "Review is due",
                output_schema: {},
                on_collision: "reset",
                deadline: "1 day",
              },
            ]
          : []),
      ],
      sink: review
        ? { input: "review", output_map: { at: "$n.score.at" } }
        : { input: "score", output_map: { score: "$n.score.ready" } },
    },
  };
}

async function run(raw: unknown, judge: JudgeProvider, store: WatchStateStore, reached = TICK) {
  const result = validateWatch(raw, ontology);
  expect(result.diagnostics.filter((d) => d.severity === "error")).toEqual([]);
  return new WatchEngine({
    watch: watchDslSchema.parse(raw).watch,
    ontology,
    journal: [],
    store,
    judge,
    timeReachedMs: reached,
    analytics: { query: () => Promise.resolve({ rows: [], columns: [] }) },
    recall: { score: () => 0 },
  }).run();
}

function scored(ready: number): JudgeVerdict {
  return { fired: true, output: { ready, later: 1 - ready } };
}
const unavailable: JudgeVerdict = {
  fired: false,
  output: {},
  unanswered: { failure: "provider", reason: "scorer unavailable" },
};

describe("decision routing", () => {
  it.each([
    [{ labels: ["one"] }, "DSL_SCHEMA_INVALID"],
    [{ labels: ["one", "one"] }, "DSL_SCHEMA_INVALID"],
    [{ labels: ["one", "true"] }, "DSL_SCHEMA_INVALID"],
    [{ labels: ["bad label", "ok"] }, "DSL_SCHEMA_INVALID"],
    [{ fire_when: "ready" }, "TYPE_MISMATCH"],
    [{ fire_when: "missing >= 0.7" }, "REF_FIELD_UNKNOWN"],
    [{ fire_when: "ready >= 'high'" }, "TYPE_MISMATCH"],
    [{ escalate_below: 1.1 }, "DSL_SCHEMA_INVALID"],
    [{ mode: "shadow" }, "DECISION_REQUIRES_INDEPENDENT_JUDGE"],
    [{ escalate_below: 0.7 }, "DECISION_REQUIRES_INDEPENDENT_JUDGE"],
  ] as const)("refuses unsafe plan %j", (options, code) => {
    const result = validateWatch(plan(options), ontology);
    expect(result.diagnostics.map((d) => d.code)).toContain(code);
  });

  it.each([
    [{ ready: 0.9, later: 0.8 }, false],
    [{ ready: 0.8, later: 0.1 }, false],
    [{ ready: 1 }, false],
    [{ ready: 1, later: 0, unexpected: 0 }, false],
    [{ ready: 0.8, later: 0.1995 }, true],
  ] as const)(
    "validates a complete scripted distribution %j with rounding tolerance",
    async (output, valid) => {
      const store = new WatchStateStore();
      const judge = new ScriptedJudge({ judgements: [{ nodeId: "score", fired: true, output }] });
      try {
        await run(plan(), judge, store, START);
        const trace = await run(plan(), judge, store);
        expect(trace.records.find((r) => r.nodeId === "score")?.detail).toBe(
          valid ? "scores passed" : "invalid scores",
        );
        expect(trace.firings).toHaveLength(valid ? 1 : 0);
      } finally {
        store.close();
      }
    },
  );

  it("never fills missing scripted labels from the default agreeing probe", async () => {
    const reference = "signature-request";
    const watch = loadWatch(reference);
    for (const node of watch.nodes) {
      if (node.type === "decision") node.labels.push("unsure");
    }
    const result = await behaviourOf(watch, { reference });
    expect(result.totalReaches).toBeGreaterThan(0);
    expect(result.firings).toEqual([]);
  }, 120_000);

  it("evaluates real predicates over scripted probabilities and counts a model-free backtest", async () => {
    for (const score of [0.79, 0.8, 0.93, 2]) {
      const store = new WatchStateStore();
      try {
        const judge = new ScriptedJudge({ judgements: [{ nodeId: "score", ...scored(score) }] });
        await run(plan(), judge, store, START);
        const trace = await run(plan(), judge, store);
        expect(trace.firings.map((f) => f.payload)).toEqual(
          score >= 0.8 && score <= 1 ? [{ score }] : [],
        );
        expect(judge.unusedJudgements()).toEqual([]);
      } finally {
        store.close();
      }
    }
    const store = new WatchStateStore();
    try {
      const judge = new CountingJudge();
      await run(plan(), judge, store, START);
      expect((await run(plan(), judge, store)).firings).toEqual([]);
      expect(judge.reachCounts()).toEqual({ score: 1 });
    } finally {
      store.close();
    }
  });

  it.each([
    [{ mode: "shadow" }, scored(0.1), "shadow: would hold"],
    [{ mode: "shadow" }, scored(0.9), "shadow: would pass"],
    [{ mode: "shadow" }, unavailable, "scores unavailable"],
    [{ escalate_below: 0.7 }, scored(0.6), "uncertain: escalated"],
    [{ escalate_below: 0.7 }, unavailable, "scores unavailable"],
    [{ escalate_below: 0.7 }, scored(0.1), "scores held"],
  ] as const)(
    "routes %j independently of score exposure (%j)",
    async (options, response, detail) => {
      const requests: JudgeRequest[] = [];
      const judge: JudgeProvider = {
        judge: (request) => {
          requests.push(request);
          return request.decision ? response : { fired: true, output: {} };
        },
      };
      const raw = plan(options, true);
      const store = new WatchStateStore();
      try {
        await run(raw, judge, store, START);
        const trace = await run(raw, judge, store);
        expect(requests[0]).toMatchObject({
          proposition: "Is this a good time for a review?",
          decision: { labels: ["ready", "later"], fireWhen: "ready >= 0.8 AND ready > later" },
          outputSchema: { ready: "number", later: "number" },
        });
        expect(trace.records.find((r) => r.nodeId === "score")?.detail).toBe(detail);
        if (detail === "scores held") {
          expect(requests).toHaveLength(1);
          expect(trace.firings).toEqual([]);
        } else {
          expect(requests).toHaveLength(2);
          expect(requests[1]?.evidence).toEqual(requests[0]?.evidence);
          expect(trace.firings.map((f) => f.payload)).toEqual([requests[0]?.evidence]);
        }
      } finally {
        store.close();
      }
    },
  );

  it("persists an unanswered decision until a later engine pass can score it", async () => {
    const raw = plan();
    const store = new WatchStateStore();
    try {
      const judge: JudgeProvider = { judge: () => unavailable };
      await run(raw, judge, store, START);
      expect((await run(raw, judge, store)).firings).toEqual([]);
      expect(store.cellsFor("review", "score")).toHaveLength(1);
      const retry = await run(raw, { judge: () => scored(0.94) }, store, TICK + 61_000);
      expect(retry.firings.map((f) => f.payload)).toEqual([{ score: 0.94 }]);
      expect(store.cellsFor("review", "score")).toHaveLength(0);
    } finally {
      store.close();
    }
  });

  it.each([{ mode: "shadow" }, { escalate_below: 0.8 }])(
    "counts independent reviews during replay of %j",
    async (options) => {
      const store = new WatchStateStore();
      const raw = plan(options, true);
      const judge = new CountingJudge();
      try {
        await run(raw, judge, store, START);
        expect((await run(raw, judge, store)).firings).toEqual([]);
        expect(judge.reachCounts()).toEqual({ score: 1, review: 1 });
      } finally {
        store.close();
      }
    },
  );

  it("bounds parked decisions per node and expires them without re-scoring when the deadline is reached", async () => {
    const raw = plan({}, false, "* * * * *");
    const store = new WatchStateStore();
    const judge: JudgeProvider = { judge: () => unavailable };
    try {
      await run(raw, judge, store, START);
      const reached = START + 51 * 60_000;
      const trace = await run(raw, judge, store, reached);
      expect(trace.records.filter((r) => r.transition === "refused")).toHaveLength(1);
      expect(store.cellsFor("review", "score")).toHaveLength(50);
      const [tick] = store.dueTimers("review", reached + 60_000).filter((t) => t.kind === "tick");
      store.clearTimer("review", "tick", tick!.keyHash, tick!.instance, "tick");
      const expired = await run(
        raw,
        {
          judge: () => {
            throw new Error("expired decision scored");
          },
        },
        store,
        reached + 48 * 3_600_000,
      );
      expect(expired.records.filter((r) => r.transition === "expired")).toHaveLength(50);
      expect(store.cellsFor("review", "score")).toEqual([]);
    } finally {
      store.close();
    }
  });
});
