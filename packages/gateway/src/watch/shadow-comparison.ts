// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { watchDslSchema } from "@omnesis/watch";
import type { TraceRow } from "./traces.js";

/** Compare a gate with its independent reviewer over the retained trace.
 * Re-keying can change the rendered key. Only pair a unique score and
 * review at the same journal sequence, never guess across retries or fan-out.
 * The reference is the reviewer's actual firing, including fire_when. */
export function compareShadowDecisions(dsl: unknown, records: readonly TraceRow[]) {
  const parsed = watchDslSchema.safeParse(dsl);
  if (!parsed.success) return [];
  const nodes = parsed.data.watch.nodes;
  const gates = new Set(
    nodes.filter((n) => n.type === "decision" && n.mode === "shadow").map((n) => n.id),
  );
  if (!gates.size) return [];
  const events = new Map<number, Map<string, TraceRow | null>>();
  for (const record of records) {
    const group = events.get(record.seq) ?? new Map<string, TraceRow | null>();
    group.set(record.nodeId, group.has(record.nodeId) ? null : record);
    events.set(record.seq, group);
  }
  return nodes.flatMap((node) => {
    if (node.type !== "llm") return [];
    const arms = Object.keys(node.inputs).filter((id) => node.inputs[id]?.role === "arm");
    const gate = arms[0];
    if (!gate || arms.length !== 1 || !gates.has(gate)) return [];
    let hits = 0,
      misses = 0,
      extra = 0,
      correctHolds = 0,
      unpaired = 0;
    for (const group of events.values()) {
      if (!group.has(gate)) continue;
      const proposed = group.get(gate)?.detail;
      const review = group.get(node.id);
      if (
        !review ||
        review.failure ||
        !["fired", "held"].includes(review.transition) ||
        (proposed !== "shadow: would pass" && proposed !== "shadow: would hold")
      ) {
        unpaired++;
        continue;
      }
      if (proposed === "shadow: would pass") {
        if (review.transition === "fired") hits++;
        else extra++;
      } else if (review.transition === "fired") misses++;
      else correctHolds++;
    }
    return [
      {
        gate,
        review: node.id,
        hits,
        misses,
        extra,
        correctHolds,
        unpaired,
        precision: hits + extra ? hits / (hits + extra) : null,
        recall: hits + misses ? hits / (hits + misses) : null,
      },
    ];
  });
}
