// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import {
  parseCognitionSynthesisRunPayload,
  type CognitionSynthesisRunPayload,
} from "../run-payloads.js";
import type { ClaimedCognitionRun } from "../storage/types.js";

const outcomes = ["actionable", "unrelated", "duplicate", "stale", "uncertain"] as const;
export type TemporalDisposition = (typeof outcomes)[number];

function pairPrefix(payload: CognitionSynthesisRunPayload): string | null {
  const ids = payload.temporalAnnotationIds;
  return payload.focus === "collision" && payload.temporalVersions && ids?.length === 2
    ? `time-overlap ${ids.join(" ")}`
    : null;
}

/** The same acknowledgement applies in memory-only mode and with Tasks. */
export function temporalDispositionInstruction(payload: CognitionSynthesisRunPayload): string {
  const prefix = pairPrefix(payload);
  return prefix
    ? `End your final note with a separate line: ${prefix} <outcome>. Replace <outcome> with exactly one of ${outcomes.join(", ")}. Use stale if the pair no longer exists and uncertain if the evidence is inconclusive. Do not add punctuation on that line.`
    : "";
}

/** A generic success cannot permanently settle an unexamined pair. Older
 * unversioned runs can finish, but cannot suppress a fresh versioned review. */
export function temporalDisposition(
  run: Pick<ClaimedCognitionRun, "kind" | "payload">,
  finalText: string,
): TemporalDisposition | "missing" | null {
  if (run.kind !== "synthesis") return null;
  const payload = parseCognitionSynthesisRunPayload(run.payload);
  if (!payload) return null;
  const prefix = pairPrefix(payload);
  if (!prefix) return null;
  const last = finalText.trim().split("\n").at(-1)?.trim();
  return outcomes.find((outcome) => last === `${prefix} ${outcome}`) ?? "missing";
}
