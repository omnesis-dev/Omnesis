// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The merge judge — the decision model decides whether a merge candidate's two
 * sides are the same human being.
 *
 * The fuzzy detector only proposes: name tokens shared across two records say
 * that they might be one person, never that they are. Two people who share a
 * first name and an employer look alike to it, and a structural rule for each
 * such case is a rule that misfires on the next. So each pending candidate's
 * evidence pack (`buildMergeAdjudicationEvidence`: both sides' names and
 * identifiers, recent documents, shared threads, co-interactors) goes to the
 * decision model with two questions: whether both sides are individual people
 * at all, and whether they are the same one. The answers settle the candidate:
 *
 *   - two individuals and the same person → a reversible system merge rule,
 *     whose reason names the model and its scores;
 *   - different people, or a side that is not a person (a meeting room, a list,
 *     a role mailbox, a newsletter) → the candidate is denied, so the pair stops
 *     returning;
 *   - anything between → it stays pending for the operator, with the verdict
 *     recorded on it.
 *
 * Verdicts go through `applyMergeAdjudication`, so the writer's guards still
 * hold whatever the model answers: self stays manual, a shared mailbox is never
 * welded, and a side that resolved differently by the time the verdict lands is
 * not merged. A model that does not answer leaves the candidate untouched.
 *
 * `shadow` asks and logs without acting, so the verdicts can be read against a
 * live corpus before they are allowed to merge anything.
 *
 * Every judgement, in either mode and whatever its outcome, leaves one row in
 * the decision ledger (`cognition_decisions`, purpose `merge-judge`) keyed to
 * the candidate, so the portal can show what the decision model said about a
 * suggestion and why it was merged, dismissed or left.
 */

import { askScore, type ScoreJudgement } from "../../brain/decision-call.js";
import { buildMergeAdjudicationEvidence } from "../../brain/merge-adjudication.js";
import { fetchSelfPersonId } from "../InteractionScoreService.js";
import {
  currentEvidenceFingerprint,
  isAdjudicationDue,
  listAllMergeCandidates,
  type ApplyMergeAdjudicationInput,
  type ApplyMergeAdjudicationResult,
  type MergeAdjudicationVerdict,
} from "../../merge-candidates.js";
import { resolveAliasSide } from "../../people.js";
import type Database from "better-sqlite3";
import type { CognitionDecisionRecord } from "../../brain/storage/decisions.js";
import type { DecisionCapability, DecisionRequest, Logger } from "@omnesis/core";

type Db = Database.Database;

export type MergeJudgeMode = "off" | "shadow" | "enforce";

/** Candidates judged per pass; the next pass takes the rest. */
export const MERGE_JUDGE_MAX_PER_PASS = 25;

export const MERGE_JUDGE_QUESTION_ID = "samePerson";

/** The mechanism the judge's decision tokens are recorded under in the daily spend. */
export const MERGE_JUDGE_SPEND_MECHANISM = "merge-judge";
export const MERGE_JUDGE_INDIVIDUALS_ID = "individuals";

/** Levels of the same-person question, lowest first. */
const SAME_PERSON_LEVELS = [
  "Different people.",
  "Probably different people. They share a common name, a surname, an employer or an email domain, but nothing specific to one individual.",
  "Cannot tell from this evidence.",
  "Probably the same person. They share something specific to one individual, such as the same full name with a matching personal address, or the same conversations.",
  "The same person: one individual seen under different addresses, names or accounts, with evidence specific to them.",
] as const;

/**
 * Whether both sides are people at all. Asked apart from the same-person
 * question, because a newsletter sender, a meeting room or a role mailbox can
 * look very like the person it belongs to and still must never be merged into
 * them.
 */
const INDIVIDUALS_LEVELS = [
  "At least one side is not an individual person: a meeting room or resource calendar, a mailing list or group, a role or team mailbox, an organisation or business, or a sender that posts on behalf of a platform, an event or a publication (a newsletter, an event calendar, a community or booking service, a marketing sender).",
  "Both sides are individual people.",
] as const;

/**
 * Same-person score at or above which two individuals are merged, and at or
 * below which they are dismissed. A merge is a rule that can be undone; a
 * dismissal is a permanent veto of the pair, so dismissing takes the clearer
 * answer: on live shadow runs, real pairs where one side had no display name
 * scored just under 1, and rooms, lists and different people near 0.
 */
export const MERGE_JUDGE_SAME_AT = 3;
export const MERGE_JUDGE_DIFFERENT_AT = 0.5;
/** Probability that both sides are individuals, at or below which the pair is dismissed, and at or above which it may merge. */
export const MERGE_JUDGE_NOT_INDIVIDUALS_AT = 0.1;
export const MERGE_JUDGE_INDIVIDUALS_AT = 0.8;

/**
 * The four cut points, settable under
 * `gateway.backfill.mergeCandidates.judgeThresholds`. The defaults are the
 * values above.
 */
export interface MergeJudgeThresholds {
  samePersonMergeAt: number;
  samePersonDismissAt: number;
  individualsMergeAt: number;
  individualsDismissAt: number;
}

export const DEFAULT_MERGE_JUDGE_THRESHOLDS: Readonly<MergeJudgeThresholds> = {
  samePersonMergeAt: MERGE_JUDGE_SAME_AT,
  samePersonDismissAt: MERGE_JUDGE_DIFFERENT_AT,
  individualsMergeAt: MERGE_JUDGE_INDIVIDUALS_AT,
  individualsDismissAt: MERGE_JUDGE_NOT_INDIVIDUALS_AT,
};

/** The configured cut points, each falling back to its default. */
export function resolveMergeJudgeThresholds(
  configured: Partial<MergeJudgeThresholds> | undefined,
): MergeJudgeThresholds {
  return { ...DEFAULT_MERGE_JUDGE_THRESHOLDS, ...configured };
}

/** The ledger's rubric version: the two questions and their wording. */
export const MERGE_JUDGE_RUBRIC_VERSION = "merge-judge-v1";

export function buildMergeJudgeRequest(evidence: string): DecisionRequest {
  return {
    state: evidence,
    questions: {
      [MERGE_JUDGE_INDIVIDUALS_ID]: {
        type: "score",
        instructions:
          "These two records come from one person's own email, chat, calendar and contacts. Judge from the evidence whether side A and side B are each an individual human being. A record known only by an address, with no display name, is still an individual when the address and the documents read as one person's.",
        criteria: INDIVIDUALS_LEVELS,
      },
      [MERGE_JUDGE_QUESTION_ID]: {
        type: "score",
        instructions:
          "A matcher has proposed that these two records describe the same human being. Judge from the evidence whether side A and side B are the same individual. Sharing a first name, a surname, an employer or an email domain does not make two people the same; one person's work and personal addresses, or their addresses at an old and a new employer, are the same person.",
        criteria: SAME_PERSON_LEVELS,
      },
    },
  };
}

const VERDICT_REASON: Record<MergeAdjudicationVerdict, string> = {
  merge: "these to be the same person",
  distinct: "these to be different people",
  unsure: "that the evidence cannot tell whether these are the same person",
};

/**
 * The verdict from both answers. A pair where either side is not a person is
 * dismissed whatever else matches; two individuals merge only on a clear
 * same-person score, and are dismissed on a clear different-people one.
 */
export function mergeJudgeVerdict(
  samePerson: number,
  individuals: number,
  thresholds: MergeJudgeThresholds = DEFAULT_MERGE_JUDGE_THRESHOLDS,
): MergeAdjudicationVerdict {
  if (individuals <= thresholds.individualsDismissAt) return "distinct";
  if (samePerson <= thresholds.samePersonDismissAt) return "distinct";
  if (samePerson >= thresholds.samePersonMergeAt && individuals >= thresholds.individualsMergeAt)
    return "merge";
  return "unsure";
}

/**
 * What a judgement did, as the ledger row's lane: the verdict when it was
 * applied (or, in shadow, would have been), `merge-held` / `distinct-held`
 * when the writer did not apply it (a guard refused the merge, or the
 * candidate was settled or gone by the time the verdict landed), and
 * `unavailable` when the model gave no usable answer.
 */
export type MergeJudgeLane =
  MergeAdjudicationVerdict | "merge-held" | "distinct-held" | "unavailable";

function appliedLane(
  verdict: MergeAdjudicationVerdict,
  outcome: ApplyMergeAdjudicationResult["outcome"],
): MergeJudgeLane {
  if (verdict === "unsure") return "unsure";
  const applied = outcome === "merged" || outcome === "already_merged" || outcome === "denied";
  return applied ? verdict : verdict === "merge" ? "merge-held" : "distinct-held";
}

/**
 * The decision-ledger row of one judgement. It runs outside any Brain run and
 * no single document anchors it, so it names neither; `record_id` is the
 * candidate. The request quotes the evidence pack and is kept on the row until
 * activity retention clears it; the verdict and score stay.
 */
export function mergeJudgeDecisionRecord(input: {
  id: string;
  candidateId: string;
  requestedModelId: string;
  judgement: ScoreJudgement;
  lane: MergeJudgeLane;
  enforced: boolean;
  thresholds: MergeJudgeThresholds;
  now: number;
}): CognitionDecisionRecord {
  const answered = input.lane !== "unavailable";
  return {
    id: input.id,
    runId: null,
    documentId: null,
    subjectDocumentId: null,
    purpose: "merge-judge",
    lane: input.lane,
    rubricVersion: MERGE_JUDGE_RUBRIC_VERSION,
    contentHash: null,
    requestedModelId: input.requestedModelId,
    modelId: answered ? input.judgement.modelId : null,
    requestJson: input.judgement.requestJson,
    responseJson: input.judgement.responseJson,
    score: answered ? input.judgement.score : null,
    threshold: input.thresholds.samePersonMergeAt,
    verdict: answered ? "pass" : "unavailable",
    error: input.judgement.error,
    reusedFrom: null,
    recordId: input.candidateId,
    enforced: input.enforced,
    latencyMs: input.judgement.latencyMs,
    inputTokens: input.judgement.inputTokens,
    createdAt: input.now,
  };
}

/** What a shadow judge remembers having judged: the candidate and the evidence it saw. */
export function mergeJudgeWorkKey(candidateId: string, evidenceFingerprint: string): string {
  return `${candidateId}:${evidenceFingerprint}`;
}

/** One candidate ready to judge: its evidence, and what the verdict will be bound to. */
export interface MergeJudgeWork {
  candidateId: string;
  evidence: string;
  evidenceFingerprint: string;
  /** The person ids both sides resolved to when the evidence was built. */
  personIds: string[];
}

/**
 * The pending candidates due a judgement, oldest evidence first, with their
 * evidence packs. Read-only; runs on a read worker. A candidate that touches
 * self is skipped: a wrong self-merge corrupts every first-person answer, so
 * self stays with the operator. `skip` names evidence already judged
 * (`candidateId:fingerprint`, see {@link mergeJudgeWorkKey}); it is passed over
 * before any evidence is built, so a shadow judge's growing record of what it
 * has seen never makes a pass build more than `limit` evidence packs.
 */
export function listMergeJudgeWork(
  db: Db,
  limit: number,
  skip: readonly string[] = [],
): MergeJudgeWork[] {
  const skipped = new Set(skip);
  const selfId = fetchSelfPersonId(db);
  const due = listAllMergeCandidates(db, "pending")
    .filter((c) => isAdjudicationDue(c))
    .sort((x, y) => x.detectedAt.localeCompare(y.detectedAt));
  const work: MergeJudgeWork[] = [];
  for (const cand of due) {
    if (work.length >= limit) break;
    const evidenceFingerprint = currentEvidenceFingerprint(cand);
    if (skipped.has(mergeJudgeWorkKey(cand.id, evidenceFingerprint))) continue;
    const personIds = [
      ...new Set([cand.sideA, cand.sideB].flatMap((s) => resolveAliasSide(db, s).map((p) => p.id))),
    ];
    if (personIds.length < 2) continue;
    if (selfId && personIds.includes(selfId)) continue;
    work.push({
      candidateId: cand.id,
      evidence: buildMergeAdjudicationEvidence(db, cand),
      evidenceFingerprint,
      personIds,
    });
  }
  return work;
}

export interface MergeJudgePassDeps {
  mode: MergeJudgeMode;
  decision: DecisionCapability | null;
  /** Due work, at most `limit`, passing over the `skip` keys. */
  listWork: (limit: number, skip: readonly string[]) => Promise<MergeJudgeWork[]>;
  apply: (input: ApplyMergeAdjudicationInput) => Promise<ApplyMergeAdjudicationResult>;
  recordSpend: (modelId: string, inputTokens: number) => Promise<void>;
  /** Appends one decision-ledger row. A failed write never changes the verdict. */
  recordDecision: (record: CognitionDecisionRecord) => Promise<void>;
  thresholds?: MergeJudgeThresholds;
  idGen: () => string;
  clock?: () => number;
  log: Logger;
  /** Evidence already judged in shadow this process, so a pass does not re-ask it. */
  shadowSeen: Set<string>;
  maxPerPass?: number;
}

export interface MergeJudgePassResult {
  judged: number;
  merge: number;
  distinct: number;
  unsure: number;
  unavailable: number;
}

export async function runMergeJudgePass(deps: MergeJudgePassDeps): Promise<MergeJudgePassResult> {
  const result: MergeJudgePassResult = {
    judged: 0,
    merge: 0,
    distinct: 0,
    unsure: 0,
    unavailable: 0,
  };
  if (deps.mode === "off" || !deps.decision) return result;
  const decision = deps.decision;
  const limit = deps.maxPerPass ?? MERGE_JUDGE_MAX_PER_PASS;
  const shadow = deps.mode === "shadow";
  // Shadow keeps nothing on the candidate, so it asks for more than it judges
  // and skips what it has already seen.
  // Shadow keeps nothing on the candidate, so it passes over what it has
  // already judged in this process.
  const work = await deps.listWork(limit, shadow ? [...deps.shadowSeen] : []);
  const thresholds = deps.thresholds ?? DEFAULT_MERGE_JUDGE_THRESHOLDS;
  const clock = deps.clock ?? Date.now;
  const record = async (w: MergeJudgeWork, judgement: ScoreJudgement, lane: MergeJudgeLane) => {
    try {
      await deps.recordDecision(
        mergeJudgeDecisionRecord({
          id: `dec_${deps.idGen()}`,
          candidateId: w.candidateId,
          requestedModelId: decision.modelId,
          judgement,
          lane,
          enforced: !shadow,
          thresholds,
          now: clock(),
        }),
      );
    } catch (error) {
      deps.log.warn(
        `merge judge: verdict for candidate ${w.candidateId} not recorded: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  };
  for (const w of work) {
    const judgement = await askScore(
      decision,
      buildMergeJudgeRequest(w.evidence),
      MERGE_JUDGE_QUESTION_ID,
      {
        recordSpend: deps.recordSpend,
        log: deps.log,
        additionalQuestionIds: [MERGE_JUDGE_INDIVIDUALS_ID],
      },
    );
    const individuals = judgement.additionalScores?.[MERGE_JUDGE_INDIVIDUALS_ID];
    if (judgement.score === null || individuals === undefined) {
      // Fail open: the candidate stays pending and due, for the next pass.
      result.unavailable += 1;
      await record(w, judgement, "unavailable");
      continue;
    }
    const verdict = mergeJudgeVerdict(judgement.score, individuals, thresholds);
    result.judged += 1;
    result[verdict] += 1;
    const score = `${judgement.score.toFixed(2)}/4, individuals ${individuals.toFixed(2)}`;
    if (shadow) {
      deps.shadowSeen.add(mergeJudgeWorkKey(w.candidateId, w.evidenceFingerprint));
      deps.log.info(
        `merge judge (shadow): candidate ${w.candidateId} → ${verdict} (score ${score}, ${judgement.modelId})`,
      );
      await record(w, judgement, verdict);
      continue;
    }
    const applied = await deps.apply({
      candidateId: w.candidateId,
      verdict,
      reason: `${judgement.modelId} judged ${VERDICT_REASON[verdict]} (same-person score ${judgement.score.toFixed(2)} of 4; both individuals ${individuals.toFixed(2)}).`,
      runId: `merge-judge:${judgement.modelId}`,
      expectedPersonIds: w.personIds,
      judgedEvidenceFingerprint: w.evidenceFingerprint,
    });
    deps.log.info(
      `merge judge: candidate ${w.candidateId} → ${verdict} (score ${score}, ${applied.outcome})`,
    );
    await record(w, judgement, appliedLane(verdict, applied.outcome));
  }
  if (result.judged > 0 || result.unavailable > 0) {
    deps.log.info(
      `merge judge${shadow ? " (shadow)" : ""}: ${result.judged} judged — ${result.merge} same, ${result.distinct} different, ${result.unsure} unsure; ${result.unavailable} unanswered`,
    );
  }
  return result;
}
