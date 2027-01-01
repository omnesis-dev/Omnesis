// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Scoring an observation at the moment it is noted.
 *
 * The morning recheck decides what ships; this earlier judgement exists for
 * the "would have pushed" log. Only a score taken when the observation was
 * noted can say whether a same-day push would have fired, and when. The
 * score is also kept as the observation's first assessment, so a morning
 * with no decision model still has something to rank by.
 */

import { isKnowledgeEvidenceReadable } from "../knowledge/storage-source-fence.js";
import {
  captureObservationScope,
  observationSources,
  recordSalienceDecision,
  salienceDecisionCapture,
  type ObservationAccess,
} from "./recheck.js";
import {
  judgeSalience,
  salienceInterestQuery,
  salienceVerdict,
  wouldHavePushed,
  type SalienceThresholds,
} from "./salience.js";
import type { DecisionCapability, Logger } from "@omnesis/core";
import type { CognitionDecisionRecord } from "../storage/decisions.js";
import type { ObservationScores } from "../storage/types.js";
import type { InterestLookup } from "../interest/engine.js";

export interface ObservationScoringInput {
  id: string;
  summary: string;
  why: string;
  userAuthored: boolean;
  citations: readonly string[];
  windowStart: number | null;
  relevantUntil: number | null;
  notedAt: number;
}

export interface ObservationScoringResult {
  scores: ObservationScores | null;
  wouldPushAt: number | null;
}

export interface ObservationScorerDeps extends ObservationAccess {
  getDecision: () => DecisionCapability | null;
  recordSpend: (modelId: string, inputTokens: number) => Promise<void>;
  recordDecision: (record: CognitionDecisionRecord) => Promise<void>;
  thresholds: () => SalienceThresholds;
  /** When the next morning brief is due, measured from `now`. */
  nextBriefAt: (now: number) => number;
  /** The owner's past reactions, shown to the salience gate. Omitted, it judges without them. */
  interest?: InterestLookup;
  log: Logger;
}

/** Build the per-run scorer the `observation_note` tool calls. */
export function createObservationScorer(
  deps: ObservationScorerDeps,
  runId: string,
): (input: ObservationScoringInput) => Promise<ObservationScoringResult> {
  return async (input) => {
    const unscored = { scores: null, wouldPushAt: null };
    const decision = deps.getDecision();
    if (!decision) return unscored;
    const scope = captureObservationScope(deps);
    const readable = () =>
      scope.current() &&
      !deps.sourceFence?.excludedDocuments(input.citations).size &&
      input.citations.every((id) => isKnowledgeEvidenceReadable(deps.db, id));
    if (!readable()) return unscored;
    const payloadCapture = salienceDecisionCapture(deps.db, {
      id: input.id,
      citations: [...input.citations],
    });
    const ownerInterest = deps.interest
      ? await deps.interest.lookup({
          text: salienceInterestQuery(input),
          includeTasks: scope.tasks,
        })
      : null;
    if (deps.interest && !readable()) return unscored;
    const judged = await judgeSalience(
      decision,
      {
        summary: input.summary,
        why: input.why,
        userAuthored: input.userAuthored,
        notedAt: input.notedAt,
        windowStart: input.windowStart,
        relevantUntil: input.relevantUntil,
        sources: observationSources(deps.db, input.citations),
        ownerInterest,
      },
      input.notedAt,
      { recordSpend: deps.recordSpend, log: deps.log },
    );
    if (!readable()) return unscored;
    await recordSalienceDecision(
      { recordDecision: deps.recordDecision },
      {
        runId,
        observation: { id: input.id, citations: [...input.citations] },
        judged,
        verdict: salienceVerdict(judged.scores, deps.thresholds()),
        threshold: deps.thresholds().minConsequence,
        lane: "note",
        now: input.notedAt,
        payloadCapture,
      },
    );
    if (judged.scores.consequence === null) return unscored;
    return {
      scores: judged.scores,
      wouldPushAt: wouldHavePushed(
        judged.scores,
        input.relevantUntil,
        deps.nextBriefAt(input.notedAt),
        input.notedAt,
      ),
    };
  };
}
