// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { labFeatureEnabled } from "../../lab/store.js";
import { OMNESIS_CHAT_SOURCE_ID } from "../../sources/omnesis-chat/ids.js";
import { recentRetrievalOutcomeCounts } from "../../sources/omnesis-chat/retrieval-outcomes.js";
import { cognitionBudgetVerdict } from "../cognition/budget.js";
import { OPEN_LOOP_SOURCE_ID } from "../open-loop-source/source-meta.js";
import { reflectionBudget } from "../reflection/budget.js";
import { planReflection } from "../reflection/plan.js";
import { synthesisNoticingDedupeKey } from "../run-payloads.js";
import { createBrainSourceFence, isBrainExcludedSource } from "../source-exclusion.js";
import {
  COGNITION_SYNTHESIS_LAST_RUN_KEY,
  getCognitionEngineState,
} from "../storage/engine-state.js";
import { pendingMorningDeliveries } from "../storage/morning-delivery.js";
import { cognitionSpendDay, getCognitionSpendDayTotal } from "../storage/spend.js";
import { withKnowledgeLookups } from "./read-lookups.js";
import { isClaimIdentifier } from "./references.js";
import { pendingReplyProfile } from "./reply-profile-change.js";
import { selectReplyProfileReview } from "./reply-profile-review.js";
import { rootInputs } from "./root-inputs.js";
import { pendingRouteReview } from "./route-pages.js";
import { KNOWLEDGE_SOURCE_ID } from "./source-meta.js";
import { inspectionDependencies, prepareInspectionEvidence } from "./verification-visibility.js";
import type { ResolvedBrainSettings } from "../config.js";
import type Database from "better-sqlite3";

type Db = Database.Database;

export interface ReviewInspectionOptions {
  settings: ResolvedBrainSettings;
  tasksEnabled: boolean;
}

/** Use the same ranked, dependency-fenced hints as a root review, without
 * the passages the model would read. A title also merits the owner-edge
 * exclusion check, including non-wiki owners with extra contextual links. */
function rootShortlist(db: Db, settings: ResolvedBrainSettings, tasks: boolean) {
  const { excludedSources } = settings;
  const fence = createBrainSourceFence(db, () => excludedSources);
  const limit = Math.min(settings.knowledge.maxFrontierNodes, 64);
  const hints = fence.excludesSource(KNOWLEDGE_SOURCE_ID)
    ? []
    : rootInputs(db, limit, tasks, excludedSources);
  const restricted = excludedSources.length > 0;
  const evidence = prepareInspectionEvidence(db, fence);
  const visible = inspectionDependencies(
    db,
    fence,
    tasks,
    64,
    (sourceId) => !!evidence(sourceId),
    () => {},
  );
  const candidates = hints
    .filter((hint) => !(restricted && hint.kind === "observation") && visible(hint.id))
    .map((hint) => ({
      id: hint.id,
      title: hint.title,
      kind: hint.kind,
      revision: hint.revision,
      meaningRevision: hint.meaningRevision,
      recentChange: !!hint.recentChange,
      orientationIncomplete: hint.orientationIncomplete,
      contentTruncated: hint.contentTruncated,
    }));
  return {
    limit,
    orientationIncomplete: candidates.length
      ? candidates.length < hints.length || candidates.some((hint) => hint.orientationIncomplete)
      : null,
    candidates,
  };
}

/** A saved queue row describes an actual enqueue, unlike the live plan.
 * Pending and completed attempts can share a key. Read only the newest
 * inserted entry from that day's dedupe index, without payload or error. */
function latestNoticing(db: Db, day: string) {
  const marker = Number(getCognitionEngineState(db, COGNITION_SYNTHESIS_LAST_RUN_KEY));
  const run = db
    .prepare<
      [string],
      {
        id: string;
        status: string;
        enqueuedAt: number;
        lastAttemptAt: number | null;
        completedAt: number | null;
      }
    >(
      `SELECT id,status,enqueued_at enqueuedAt,last_attempt_at lastAttemptAt,completed_at completedAt
       FROM cognition_runs INDEXED BY idx_cognition_runs_dedupe
       WHERE dedupe_key=? ORDER BY rowid DESC LIMIT 1`,
    )
    .get(synthesisNoticingDedupeKey(day));
  return {
    lastEnqueuedAt: Number.isSafeInteger(marker) && marker > 0 ? marker : null,
    todayRun: run ?? null,
  };
}

function noticingPreview(
  db: Db,
  now: number,
  cfg: ResolvedBrainSettings,
  tasks: boolean,
  deadline: number,
) {
  const day = cognitionSpendDay(now);
  const spent = getCognitionSpendDayTotal(db, day);
  const verdict = cognitionBudgetVerdict(db, cfg.budget, now);
  // RecentComparisons lives in the active agent process. A diagnostic
  // must neither consume an offer nor imply it knows the 48-hour filter.
  const plan = cfg.synthesis.enabled ? planReflection(db, now, cfg, tasks) : null;
  const evidence = prepareInspectionEvidence(
    db,
    createBrainSourceFence(db, () => cfg.excludedSources),
  );
  // The planner applies source, deletion and original-document fences in
  // this same snapshot. Omit a whole group if any ref is not an opaque ID.
  const groups = plan
    ? plan.leads
        .slice(0, 3)
        .filter(
          ({ mode, ids }) =>
            ids.length === (mode === "revisit" ? 1 : 2) &&
            ids.every((id) => isClaimIdentifier(id) && !!evidence(id)),
        )
        .map(({ mode, ids }) => ({ mode, ids }))
    : null;
  const candidates = groups ? { compare: 0, change: 0, revisit: 0 } : null;
  if (groups && candidates) for (const group of groups) candidates[group.mode]++;
  const mode: "off" | "compact" | "standard" = !plan
    ? "off"
    : plan.compact
      ? "compact"
      : "standard";
  // Sample sealed outcomes, including recoveries. No term extraction or
  // attempt to infer the number of unanswered user questions.
  const outcomes =
    plan &&
    cfg.interest.enabled &&
    !isBrainExcludedSource(cfg.excludedSources, OMNESIS_CHAT_SOURCE_ID) &&
    performance.now() < deadline
      ? recentRetrievalOutcomeCounts(db, now - cfg.synthesisLookbackMs, now)
      : null;
  return {
    enabled: cfg.synthesis.enabled,
    lookbackMs: cfg.synthesisLookbackMs,
    cadenceHours: cfg.synthesis.cadenceHours,
    maxPerDay: cfg.synthesis.maxPerDay,
    ...latestNoticing(db, day),
    mode,
    repeatSuppression: "unknown" as const,
    candidates,
    groups,
    disputed: plan && cfg.interest.enabled && !cfg.excludedSources.length ? plan.disputed : null,
    retrievalOutcomes: outcomes?.total ?? null,
    missedOutcomes: outcomes?.missed ?? null,
    emptyOutcomes: outcomes?.empty ?? null,
    proofGapOutcomes: outcomes?.proofGap ?? null,
    budget: {
      day,
      dailyRuns: cfg.budget.dailyRuns,
      dailyTokens: cfg.budget.dailyTokens,
      usedRuns: spent?.runs ?? 0,
      usedTokens: (spent?.promptTokens ?? 0) + (spent?.completionTokens ?? 0),
      exhausted: verdict.exhausted ? verdict.dimension : null,
      ...reflectionBudget(db, now, cfg.budget),
    },
  };
}

/** One IO-worker snapshot. Each production selector bounds its own sample.
 * Stop starting optional follow-up reads after one second of worker time.
 * Nothing here consumes a checkpoint, advances a job or publishes a brief. */
export function readKnowledgeReviewInspection(
  db: Db,
  now: number,
  options: ReviewInspectionOptions,
) {
  return db.transaction(() => withKnowledgeLookups(db, inspect))();

  function inspect() {
    const deadline = performance.now() + 1000;
    const { settings } = options;
    const excluded = settings.excludedSources;
    const tasks =
      options.tasksEnabled &&
      labFeatureEnabled(db, "tasks") &&
      !isBrainExcludedSource(excluded, OPEN_LOOP_SOURCE_ID);
    const root = rootShortlist(db, settings, tasks);
    const noticing = noticingPreview(db, now, settings, tasks, deadline);
    const profile = pendingReplyProfile(db);
    const visible = profile && !isBrainExcludedSource(excluded, profile.sourceType);
    const candidateReplies =
      visible && !noticing.budget.exhausted && performance.now() < deadline
        ? selectReplyProfileReview(db, profile, excluded).replies.length
        : null;
    return {
      asOf: now,
      root,
      noticing,
      routing: {
        reviewPending: !!pendingRouteReview(db),
        replyProfilePending: !!profile,
        replyProfileThrough: visible ? profile.through : null,
        candidateReplies,
      },
      deliveryIntents: pendingMorningDeliveries(db).map(({ day, runId, preparedAt }) => ({
        day,
        runId,
        preparedAt,
      })),
    };
  }
}
