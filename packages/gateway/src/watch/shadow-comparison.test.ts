// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { expect, it } from "vitest";
import { compareShadowDecisions } from "./shadow-comparison.js";
import type { TraceRow } from "./traces.js";

it("compares shadow predictions only with unambiguous answered reviews", () => {
  const dsl = {
    watch: {
      name: "schedule",
      firing_policy: "stays_active",
      ontology_fingerprint: "sample",
      nodes: [
        { id: "tick", type: "source.time", recurring: "0 9 * * *" },
        {
          id: "gate",
          type: "decision",
          inputs: { tick: { role: "arm" } },
          mode: "shadow",
          question: "Due?",
          labels: ["due", "later"],
          fire_when: "due > later",
        },
        {
          id: "review",
          type: "llm",
          mode: "judge",
          proposition: "A review is due",
          inputs: { gate: { role: "arm" } },
          output_schema: {},
          deadline: "1 day",
          on_collision: "reset",
        },
      ],
      sink: { input: "review" },
    },
  };
  const records: TraceRow[] = [];
  for (let seq = 1; seq <= 6; seq++) {
    const base = {
      watchId: "schedule",
      seq,
      key: "singleton",
      at: "2026-01-01T00:00:00Z",
      failure: null,
    };
    records.push({
      ...base,
      nodeId: "gate",
      detail: seq % 2 ? "shadow: would pass" : "shadow: would hold",
      transition: "fired",
    });
    const review = {
      ...base,
      nodeId: "review",
      detail: null,
      transition: seq <= 2 ? "fired" : "held",
      failure: seq === 5 ? "provider" : null,
    };
    records.push(review);
    if (seq === 6) records.push(review);
  }
  expect(compareShadowDecisions(dsl, records)).toEqual([
    {
      gate: "gate",
      review: "review",
      hits: 1,
      misses: 1,
      extra: 1,
      correctHolds: 1,
      unpaired: 2,
      precision: 0.5,
      recall: 0.5,
    },
  ]);
  expect(compareShadowDecisions(dsl, [])[0]).toMatchObject({ precision: null, recall: null });
});
