// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { DEFAULT_INVESTIGATION_BUDGET, type LlmNode } from "../dsl/schema.js";
import { durationMs, investigationHorizon } from "../time/duration.js";
import type { NodeCell } from "./state.js";
import type { JudgeRequest } from "./providers.js";

type Payload = Record<string, unknown>;

// The latest signal is already in the cell. Only historical snapshots need
// clipping. Keep separate slots so a payload field cannot impersonate history.
function snapshot(value: Payload): Payload {
  const text = JSON.stringify(value);
  return text.length <= 1600 ? value : { truncated_json: text.slice(0, 1600) };
}

export function accumulatedContext(
  existing: NodeCell | undefined,
  current: Payload,
  atMs: number,
  seq: number,
  recheck: boolean,
  sinceMs = -Infinity,
) {
  const slots = existing?.slots ?? {};
  const previous = slots["latest"];
  const advance = previous && !recheck;
  const latest =
    recheck && previous
      ? previous
      : {
          seq,
          payload: { at_ms: atMs, evidence: snapshot(current) },
        };
  const history = Object.entries(slots)
    .filter(([name]) => name.startsWith("event_"))
    .sort(([a], [b]) => Number(a.slice(6)) - Number(b.slice(6)))
    .map(([, slot]) => slot);
  if (advance) history.push(previous);
  const retained = history.filter((entry) => Number(entry.payload["at_ms"]) >= sinceMs).slice(-8);
  const count = Number(slots["meta"]?.payload["events_seen"] ?? 0) + (recheck ? 0 : 1);
  // Older cells kept input and model output mixed together. Preserve that
  // context as an explicitly unverified assessment on the first upgrade.
  const legacy =
    existing && !previous
      ? { at_ms: existing.armedAtMs, legacy_unverified: snapshot(existing.payload) }
      : undefined;
  const prior = slots["assessment"]?.payload ?? legacy;
  const state = prior && Number(prior["at_ms"]) >= sinceMs ? prior : undefined;
  return {
    evidence: {
      current_evidence: recheck && legacy ? {} : current,
      previous_state: state ?? null,
      evidence_history: retained.map((entry) => entry.payload),
      events_seen: count,
    },
    save(output: Payload | undefined): NodeCell["slots"] {
      // Keep the typed assessment alongside its input for historical
      // comparisons. An unanswered retry contributes no new assessment.
      const entry = output
        ? { ...latest, payload: { ...latest.payload, assessment: snapshot(output) } }
        : latest;
      const result: NodeCell["slots"] = {
        latest: entry,
        meta: { seq, payload: { events_seen: count } },
      };
      retained.forEach((entry, i) => {
        result[`event_${i}`] = entry;
      });
      if (output || state)
        result["assessment"] = {
          seq,
          payload: output ? { at_ms: atMs, output: snapshot(output) } : state!,
        };
      return result;
    },
  };
}

/** Scope is anchored to the virtual evaluation clock, including during replay. */
export function investigationFor(
  node: LlmNode,
  untilMs: number,
  timezoneMinutes: number,
): JudgeRequest["investigation"] {
  if (node.mode !== "investigation") return undefined;
  const duration = investigationHorizon(node.scope?.horizon ?? "");
  if (!duration || !node.tools?.length) throw new Error("Invalid investigation scope");
  let sinceMs = untilMs - durationMs(duration);
  if (duration.unit === "business_days") {
    sinceMs = untilMs;
    for (let left = duration.amount; left > 0;) {
      sinceMs -= 86400000;
      const day = new Date(sinceMs + timezoneMinutes * 60000).getUTCDay();
      if (day > 0 && day < 6) left--;
    }
  }
  return {
    sinceMs: Math.ceil(sinceMs),
    untilMs,
    sources: node.scope?.sources,
    maxDocuments: node.scope?.max_documents ?? 20,
    tools: node.tools,
    budget: node.budget ?? DEFAULT_INVESTIGATION_BUDGET,
  };
}
