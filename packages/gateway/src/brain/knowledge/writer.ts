// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/** Leaf mutations shared by the worker and in-process test gate. */
import { enqueueCognitionRun, type EnqueueCognitionRunInput } from "../storage/run-queue.js";
import { publishKnowledgeCues } from "./cue-index.js";
import { reconsiderReplyProfile } from "./reply-profile-review.js";
import { discardSupersededRoutes } from "./route-retention.js";
import { continueRouteOutcomes } from "./route-outcomes.js";
import { recordOutcomeAssessmentAttempt } from "./outcome-assessment.js";
import { reconsiderPublishedRetrieval } from "./retrieval-reconsideration.js";
import { admitCanonicalMaintenance } from "./canonical-admission.js";
import { continueKnowledgeRun } from "./continuation.js";
import {
  queueKnowledgeProjectionCleanup,
  ackKnowledgeProjectionCleanup,
} from "./mirror-storage.js";
import {
  startOrganizationBatch,
  completeOrganizationBatch,
  abandonOrganizationBatch,
} from "./organization-writer.js";
import { admitKnowledgeOrganization } from "./organization.js";
import { gateOrganizationSources } from "./organization-cohorts.js";
import {
  refreshKnowledgeWork,
  recordKnowledgeDiscoveryTargets,
  scheduleKnowledgeReview,
  setKnowledgeCheckpoint,
} from "./work-lifecycle.js";
import { recordKnowledgeDecision } from "./decision-storage.js";
import { advanceKnowledgeOwnerSync } from "./owner-sync.js";
import { setKnowledgeLink } from "./links.js";
import { retireKnowledgeWikiPage } from "./wiki-retirement.js";
import { exemptUnreadableClaims } from "./unreadable-support.js";
import { projectLoop, saveProjectedOwner } from "./loop-projection.js";
import { attemptLegacyOwnerConversion } from "./owner-conversion.js";
import {
  saveKnowledgeNode,
  registerKnowledgeEvidence,
  recordKnowledgeSourceChange,
  advanceKnowledgeCascade,
  invalidateKnowledgeDependents,
  ackKnowledgeChanges,
} from "./storage.js";
import {
  enqueueKnowledgeWork,
  retireHistoricalKnowledgeWorkBeyond,
  retireKnowledgeWorkFromExcludedSources,
  retireRewrittenHistoryChangeWork,
  createKnowledgeBatch,
  appendKnowledgeFrontier,
  appendKnowledgeBatchWork,
  promoteBlockingKnowledgeBatches,
  setKnowledgeFrontierOutcome,
  countKnowledgeOffers,
  settleKnowledgeFrontier,
  finishKnowledgeBatch,
  type CreateKnowledgeBatch,
} from "./work.js";
import {
  publishKnowledgeCandidate,
  recordKnowledgeCoverage,
  proposeKnowledgeCandidate,
  settleKnowledgeCandidate,
} from "./discovery.js";
import type { WriterCallFn } from "../../write-gate.js";
import type Database from "better-sqlite3";

/** Upgrade pending, never-attempted root batches without changing their due time. */
function classifyInitialRootBatches(db: Database.Database, rootId: string): void {
  db.prepare(
    `UPDATE cognition_runs SET payload_json=json_set(payload_json,'$.schedulingClass','initial-root')
    WHERE id IN (SELECT r.id FROM knowledge_work w
      JOIN knowledge_nodes n ON n.id=w.subject_id
      JOIN knowledge_batches b ON b.id=w.batch_id
      JOIN cognition_runs r ON r.id=b.run_id
      WHERE w.subject_kind='node' AND w.subject_id=? AND w.status='batched' AND r.kind='synthesis' AND r.status='pending' AND r.attempts=0
        AND json_extract(r.payload_json,'$.focus')='knowledge-maintenance'
        AND json_extract(r.payload_json,'$.schedulingClass') IS NULL
        AND n.kind='root' AND trim(n.plain_text)=''
      ORDER BY r.enqueued_at,r.id LIMIT 32)`,
  ).run(rootId);
}

function startKnowledgeBatch(
  db: Database.Database,
  input: CreateKnowledgeBatch,
  run: EnqueueCognitionRunInput,
  now: number,
): void {
  if (run.id !== input.runId || run.kind !== "synthesis" || run.dedupeKey !== undefined)
    throw new Error("Knowledge batch requires its own synthesis run identity");
  db.transaction(() => {
    const existing = db
      .prepare<[string], { run_id: string }>("SELECT run_id FROM knowledge_batches WHERE id=?")
      .get(input.id);
    createKnowledgeBatch(db, input, now);
    if (existing) {
      if (existing.run_id !== run.id) throw new Error("Knowledge batch identity conflict");
      return;
    }
    enqueueCognitionRun(db, run, now);
  })();
}

export const knowledgeWriterHandlers = {
  "knowledge.outcomeAssessmentAttempt": recordOutcomeAssessmentAttempt,
  "knowledge.admitCanonical": admitCanonicalMaintenance,
  "knowledge.continueRun": continueKnowledgeRun,
  "knowledge.classifyInitialRootBatches": classifyInitialRootBatches,
  "knowledge.startOrganization": startOrganizationBatch,
  "knowledge.completeOrganization": completeOrganizationBatch,
  "knowledge.admitOrganization": admitKnowledgeOrganization,
  "knowledge.gateOrganizationSources": gateOrganizationSources,
  "knowledge.queueProjectionCleanup": queueKnowledgeProjectionCleanup,
  "knowledge.ackProjectionCleanup": ackKnowledgeProjectionCleanup,
  "knowledge.refreshWork": refreshKnowledgeWork,
  "knowledge.publishCues": publishKnowledgeCues,
  "knowledge.reconsiderReplyProfile": reconsiderReplyProfile,
  "knowledge.discardSupersededRoutes": discardSupersededRoutes,
  "knowledge.continueRouteOutcomes": continueRouteOutcomes,
  "knowledge.discoveryTargets": recordKnowledgeDiscoveryTargets,
  "knowledge.publishCandidate": publishKnowledgeCandidate,
  "knowledge.decision": recordKnowledgeDecision,
  "knowledge.link": setKnowledgeLink,
  "knowledge.retire": retireKnowledgeWikiPage,
  "knowledge.syncOwners": advanceKnowledgeOwnerSync,
  "knowledge.adoptWork": appendKnowledgeBatchWork,
  "knowledge.promoteBlockingBatches": promoteBlockingKnowledgeBatches,
  "knowledge.convertOwner": attemptLegacyOwnerConversion,
  "knowledge.saveOwned": saveProjectedOwner,
  "knowledge.projectLoop": projectLoop,
  "knowledge.checkpoint": setKnowledgeCheckpoint,
  "knowledge.scheduleReview": scheduleKnowledgeReview,
  "knowledge.abandonBatch": abandonOrganizationBatch,
  "knowledge.save": saveKnowledgeNode,
  "knowledge.evidence": registerKnowledgeEvidence,
  "knowledge.sourceChanged": recordKnowledgeSourceChange,
  "knowledge.invalidate": invalidateKnowledgeDependents,
  "knowledge.ackChanges": ackKnowledgeChanges,
  "knowledge.enqueue": enqueueKnowledgeWork,
  "knowledge.retireBeyondHorizon": retireHistoricalKnowledgeWorkBeyond,
  "knowledge.retireExcludedSources": retireKnowledgeWorkFromExcludedSources,
  "knowledge.retireRewrittenHistory": retireRewrittenHistoryChangeWork,
  "knowledge.startBatch": startKnowledgeBatch,
  "knowledge.appendFrontier": appendKnowledgeFrontier,
  "knowledge.frontierOutcome": setKnowledgeFrontierOutcome,
  "knowledge.countOffers": countKnowledgeOffers,
  "knowledge.exemptUnreadableClaims": exemptUnreadableClaims,
  "knowledge.finishBatch": finishKnowledgeBatch,
  "knowledge.settleFrontier": settleKnowledgeFrontier,
  "knowledge.coverage": recordKnowledgeCoverage,
  "knowledge.reconsiderRetrieval": reconsiderPublishedRetrieval,
  "knowledge.proposeCandidate": proposeKnowledgeCandidate,
  "knowledge.settleCandidate": settleKnowledgeCandidate,
} as const;

type Handlers = typeof knowledgeWriterHandlers;
type Args<F> = F extends (db: Database.Database, ...args: infer A) => unknown ? A : never;
type Result<F> = F extends (...args: never[]) => infer R ? R : never;
/**
 * The cascade is dispatched yieldably (`writerYieldableHandlers`), so it is not
 * in the plain handler map; its gate entry takes the same two arguments.
 */
export type KnowledgeWriteGate = {
  [K in keyof Handlers]: (...args: Args<Handlers[K]>) => Promise<Result<Handlers[K]>>;
} & {
  "knowledge.advanceCascade": (
    limit: number,
    now: number,
  ) => Promise<ReturnType<typeof advanceKnowledgeCascade>>;
};
export type KnowledgeWriterCall = <K extends keyof Handlers>(
  op: K,
  args: Args<Handlers[K]>,
) => Promise<Result<Handlers[K]>>;

export function knowledgeGateFromCall(call: WriterCallFn): KnowledgeWriteGate {
  return {
    "knowledge.admitCanonical": (...args) => call("knowledge.admitCanonical", args),
    "knowledge.continueRun": (...args) => call("knowledge.continueRun", args),
    "knowledge.startOrganization": (...args) => call("knowledge.startOrganization", args),
    "knowledge.completeOrganization": (...args) => call("knowledge.completeOrganization", args),
    "knowledge.admitOrganization": (...args) => call("knowledge.admitOrganization", args),
    "knowledge.gateOrganizationSources": (...args) =>
      call("knowledge.gateOrganizationSources", args),
    "knowledge.queueProjectionCleanup": (...args) => call("knowledge.queueProjectionCleanup", args),
    "knowledge.ackProjectionCleanup": (...args) => call("knowledge.ackProjectionCleanup", args),
    "knowledge.refreshWork": (...args) => call("knowledge.refreshWork", args),
    "knowledge.publishCues": (...args) => call("knowledge.publishCues", args),
    "knowledge.reconsiderReplyProfile": (...args) => call("knowledge.reconsiderReplyProfile", args),
    "knowledge.discardSupersededRoutes": (...args) =>
      call("knowledge.discardSupersededRoutes", args),
    "knowledge.continueRouteOutcomes": (...args) => call("knowledge.continueRouteOutcomes", args),
    "knowledge.discoveryTargets": (...args) => call("knowledge.discoveryTargets", args),
    "knowledge.publishCandidate": (...args) => call("knowledge.publishCandidate", args),
    "knowledge.decision": (...args) => call("knowledge.decision", args),
    "knowledge.link": (...args) => call("knowledge.link", args),
    "knowledge.retire": (...args) => call("knowledge.retire", args),
    "knowledge.syncOwners": (...args) => call("knowledge.syncOwners", args),
    "knowledge.adoptWork": (...args) => call("knowledge.adoptWork", args),
    "knowledge.promoteBlockingBatches": (...args) => call("knowledge.promoteBlockingBatches", args),
    "knowledge.convertOwner": (...args) => call("knowledge.convertOwner", args),
    "knowledge.saveOwned": (...args) => call("knowledge.saveOwned", args),
    "knowledge.projectLoop": (...args) => call("knowledge.projectLoop", args),
    "knowledge.checkpoint": (...args) => call("knowledge.checkpoint", args),
    "knowledge.scheduleReview": (...args) => call("knowledge.scheduleReview", args),
    "knowledge.abandonBatch": (...args) => call("knowledge.abandonBatch", args),
    "knowledge.save": (...args) => call("knowledge.save", args),
    "knowledge.evidence": (...args) => call("knowledge.evidence", args),
    "knowledge.sourceChanged": (...args) => call("knowledge.sourceChanged", args),
    "knowledge.advanceCascade": (...args) => call("knowledge.advanceCascade", args),
    "knowledge.invalidate": (...args) => call("knowledge.invalidate", args),
    "knowledge.ackChanges": (...args) => call("knowledge.ackChanges", args),
    "knowledge.enqueue": (...args) => call("knowledge.enqueue", args),
    "knowledge.retireBeyondHorizon": (...args) => call("knowledge.retireBeyondHorizon", args),
    "knowledge.retireExcludedSources": (...args) => call("knowledge.retireExcludedSources", args),
    "knowledge.retireRewrittenHistory": (...args) => call("knowledge.retireRewrittenHistory", args),
    "knowledge.classifyInitialRootBatches": (...args) =>
      call("knowledge.classifyInitialRootBatches", args),
    "knowledge.startBatch": (...args) => call("knowledge.startBatch", args),
    "knowledge.appendFrontier": (...args) => call("knowledge.appendFrontier", args),
    "knowledge.frontierOutcome": (...args) => call("knowledge.frontierOutcome", args),
    "knowledge.countOffers": (...args) => call("knowledge.countOffers", args),
    "knowledge.exemptUnreadableClaims": (...args) => call("knowledge.exemptUnreadableClaims", args),
    "knowledge.finishBatch": (...args) => call("knowledge.finishBatch", args),
    "knowledge.settleFrontier": (...args) => call("knowledge.settleFrontier", args),
    "knowledge.coverage": (...args) => call("knowledge.coverage", args),
    "knowledge.outcomeAssessmentAttempt": (...args) =>
      call("knowledge.outcomeAssessmentAttempt", args),
    "knowledge.reconsiderRetrieval": (...args) => call("knowledge.reconsiderRetrieval", args),
    "knowledge.proposeCandidate": (...args) => call("knowledge.proposeCandidate", args),
    "knowledge.settleCandidate": (...args) => call("knowledge.settleCandidate", args),
  };
}

export function directKnowledgeGate(db: Database.Database): KnowledgeWriteGate {
  return {
    "knowledge.admitCanonical": async (...args) => admitCanonicalMaintenance(db, ...args),
    "knowledge.continueRun": async (...args) => continueKnowledgeRun(db, ...args),
    "knowledge.startOrganization": async (...args) => startOrganizationBatch(db, ...args),
    "knowledge.completeOrganization": async (...args) => completeOrganizationBatch(db, ...args),
    "knowledge.admitOrganization": async (...args) => admitKnowledgeOrganization(db, ...args),
    "knowledge.gateOrganizationSources": async (...args) => gateOrganizationSources(db, ...args),
    "knowledge.queueProjectionCleanup": async (...args) =>
      queueKnowledgeProjectionCleanup(db, ...args),
    "knowledge.ackProjectionCleanup": async (...args) => ackKnowledgeProjectionCleanup(db, ...args),
    "knowledge.refreshWork": async (...args) => refreshKnowledgeWork(db, ...args),
    "knowledge.publishCues": async (...args) => publishKnowledgeCues(db, ...args),
    "knowledge.reconsiderReplyProfile": async (...args) => reconsiderReplyProfile(db, ...args),
    "knowledge.discardSupersededRoutes": async (...args) => discardSupersededRoutes(db, ...args),
    "knowledge.continueRouteOutcomes": async (...args) => continueRouteOutcomes(db, ...args),
    "knowledge.discoveryTargets": async (...args) => recordKnowledgeDiscoveryTargets(db, ...args),
    "knowledge.publishCandidate": async (...args) => publishKnowledgeCandidate(db, ...args),
    "knowledge.decision": async (...args) => recordKnowledgeDecision(db, ...args),
    "knowledge.link": async (...args) => setKnowledgeLink(db, ...args),
    "knowledge.retire": async (...args) => retireKnowledgeWikiPage(db, ...args),
    "knowledge.syncOwners": async (...args) => advanceKnowledgeOwnerSync(db, ...args),
    "knowledge.adoptWork": async (...args) => appendKnowledgeBatchWork(db, ...args),
    "knowledge.promoteBlockingBatches": async (...args) =>
      promoteBlockingKnowledgeBatches(db, ...args),
    "knowledge.convertOwner": async (...args) => attemptLegacyOwnerConversion(db, ...args),
    "knowledge.saveOwned": async (...args) => saveProjectedOwner(db, ...args),
    "knowledge.projectLoop": async (...args) => projectLoop(db, ...args),
    "knowledge.checkpoint": async (...args) => setKnowledgeCheckpoint(db, ...args),
    "knowledge.scheduleReview": async (...args) => scheduleKnowledgeReview(db, ...args),
    "knowledge.abandonBatch": async (...args) => abandonOrganizationBatch(db, ...args),
    "knowledge.save": async (...args) => saveKnowledgeNode(db, ...args),
    "knowledge.evidence": async (...args) => registerKnowledgeEvidence(db, ...args),
    "knowledge.sourceChanged": async (...args) => recordKnowledgeSourceChange(db, ...args),
    "knowledge.advanceCascade": async (limit, now) => advanceKnowledgeCascade(db, limit, now),
    "knowledge.invalidate": async (...args) => invalidateKnowledgeDependents(db, ...args),
    "knowledge.ackChanges": async (...args) => ackKnowledgeChanges(db, ...args),
    "knowledge.enqueue": async (...args) => enqueueKnowledgeWork(db, ...args),
    "knowledge.retireBeyondHorizon": async (...args) =>
      retireHistoricalKnowledgeWorkBeyond(db, ...args),
    "knowledge.retireExcludedSources": async (...args) =>
      retireKnowledgeWorkFromExcludedSources(db, ...args),
    "knowledge.retireRewrittenHistory": async (...args) =>
      retireRewrittenHistoryChangeWork(db, ...args),
    "knowledge.classifyInitialRootBatches": async (...args) =>
      classifyInitialRootBatches(db, ...args),
    "knowledge.startBatch": async (...args) => startKnowledgeBatch(db, ...args),
    "knowledge.appendFrontier": async (...args) => appendKnowledgeFrontier(db, ...args),
    "knowledge.frontierOutcome": async (...args) => setKnowledgeFrontierOutcome(db, ...args),
    "knowledge.countOffers": async (...args) => countKnowledgeOffers(db, ...args),
    "knowledge.exemptUnreadableClaims": async (...args) => exemptUnreadableClaims(db, ...args),
    "knowledge.finishBatch": async (...args) => finishKnowledgeBatch(db, ...args),
    "knowledge.settleFrontier": async (...args) => settleKnowledgeFrontier(db, ...args),
    "knowledge.coverage": async (...args) => recordKnowledgeCoverage(db, ...args),
    "knowledge.outcomeAssessmentAttempt": async (...args) =>
      recordOutcomeAssessmentAttempt(db, ...args),
    "knowledge.reconsiderRetrieval": async (...args) => reconsiderPublishedRetrieval(db, ...args),
    "knowledge.proposeCandidate": async (...args) => proposeKnowledgeCandidate(db, ...args),
    "knowledge.settleCandidate": async (...args) => settleKnowledgeCandidate(db, ...args),
  };
}
