// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { routingTerms } from "@omnesis/gateway/src/brain/knowledge/cue-index.js";
import { version } from "../sleep/chronicle.mjs";
import type { DayPlan } from "../sleep/study.mjs";
import type { Row } from "../sleep-world/material.mjs";

// A usable fallback needs no vectors, generations or synthetic topic
// information. Score against the same question and current activity.
export function lexical(context: string, rows: Row[]) {
  const weights = new Map(routingTerms(context).map((t) => [t, 0]));
  const docs = rows.map((row) => {
    const words = new Set(routingTerms(row.title + "\n" + row.content));
    for (const t of words) if (weights.has(t)) weights.set(t, weights.get(t)! + 1);
    return { row, words };
  });
  for (const [t, n] of weights) weights.set(t, Math.log((docs.length + 1) / (n + 0.5)));
  return docs
    .map(({ row, words }) => ({
      row,
      score: [...words].reduce((s, t) => s + (weights.get(t) ?? 0), 0),
    }))
    .sort((a, b) => b.score - a.score)
    .map((p) => p.row);
}

// A topical anchor alone can drag a weak or generic neighbour into view.
// Credit the weaker endpoint for independent support under another
// ordinary retrieval view. No synthetic distractor or shuffled view votes.
export function support(order: DayPlan["orders"][number]) {
  const stamps = new Map(order.contrast.map((row) => [row, version(row)]));
  const best = new Map<string, number>();
  for (const rows of [
    order.contrast,
    order.positive,
    order.dream,
    order.dense,
    order.activity,
    order.hybrid,
  ]) {
    for (const [i, row] of rows.entries()) {
      const id = stamps.get(row) ?? version(row);
      best.set(id, Math.min(i, best.get(id) ?? Infinity));
    }
  }
  return best;
}
