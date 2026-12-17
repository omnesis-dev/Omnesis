// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { expect, it } from "vitest";
import { watchDslSchema } from "../dsl/schema.js";
import { Ontology } from "../ontology/snapshot.js";
import { investigationHorizon } from "../time/duration.js";
import { WatchEngine } from "./engine.js";
import { WatchStateStore } from "./state.js";

it("anchors overdue investigations to each tick and retains bounded state across passes", async () => {
  const store = new WatchStateStore();
  const ontology = Ontology.parse({
    fingerprint: "review",
    sources: [],
    analyticsTables: [],
    people: [],
  });
  const watch = watchDslSchema.parse({
    watch: {
      name: "review",
      firing_policy: "stays_active",
      ontology_fingerprint: "review",
      nodes: [
        { type: "source.time", id: "tick", recurring: "0 9 * * *" },
        {
          type: "llm",
          id: "review",
          mode: "investigation",
          inputs: { tick: { role: "arm" } },
          on_collision: "accumulate",
          proposition: "A delivery occurred",
          tools: ["search"],
          scope: { horizon: "1 business_day" },
          output_schema: { summary: "string" },
        },
      ],
      sink: { input: "review" },
    },
  }).watch;
  const seen: unknown[] = [];
  const times: number[] = [];
  const run = (day: number) =>
    new WatchEngine({
      watch,
      store,
      ontology,
      journal: [],
      timeReachedMs: Date.UTC(2026, 2, day, 10),
      judge: {
        judge(request) {
          times.push(request.investigation!.untilMs);
          seen.push(request.evidence);
          return { fired: true, output: { summary: "x".repeat(10000) } };
        },
      },
      recall: { score: () => 0 },
      analytics: { query: () => Promise.resolve({ rows: [], columns: [] }) },
    }).run();
  try {
    await run(1);
    await run(4);
    await run(5);
    expect(times).toEqual([2, 3, 4, 5].map((day) => Date.UTC(2026, 2, day, 9)));
    expect(seen[3]).toMatchObject({
      events_seen: 4,
      evidence_history: [{ at_ms: times[2] }],
      previous_state: { output: { truncated_json: expect.any(String) } },
    });
    expect(JSON.stringify(seen[3]).length).toBeLessThan(5000);
  } finally {
    store.close();
  }
});

it("bounds the actual search interval and requires millisecond precision", () => {
  expect(investigationHorizon("3660 business_days")).toBeNull();
  expect(investigationHorizon("0.0005 seconds")).toBeNull();
  expect(investigationHorizon("3660 days")).not.toBeNull();
});
