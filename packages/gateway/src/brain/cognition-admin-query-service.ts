// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Read-side service for the operator Cognition HTTP surface.
 *
 * Route collaborators parse HTTP input and shape responses; every database
 * and transcript-store read stays here so the route layer has no repository
 * knowledge.
 */

import { parseSourceKey, type CognitionDocumentRef } from "@omnesis/core";
import { getDocumentTitlesAndSources } from "../db.js";
import { NotFoundError } from "../http/errors.js";
import {
  mutableListRevision,
  readListPage,
  type MutableListRevisionScope,
} from "../data/list-revisions.js";
import {
  listTemporalAnnotations,
  temporalAnnotationStats,
} from "../enrichment/temporal-annotations/storage.js";
import { readDecisionPayload } from "./decision-payload.js";
import { areDecisionSourcesReadable, readRetainedDecisionInput } from "./decision-read-privacy.js";
import { listKnowledgeDecisionsForRun } from "./knowledge/decision-query.js";
import { historyHorizonFloor } from "./knowledge/history-horizon.js";
import { summarizeCognitionTranscript } from "./decision-view.js";
import { artifactProvenance } from "./artifact-provenance.js";
import { displayPersonRefs } from "./person-refs.js";
import { countBootstrapProcessed } from "./storage/bootstrap.js";
import { readBootstrapBacklog, readBootstrapTimeline } from "./bootstrap-status.js";
import {
  getObservation,
  listObservationOutcomes,
  listObservations,
  listObservationsForLoop,
  listWouldPushLog,
} from "./storage/observations.js";
import {
  latestSentMorningBrief,
  listMorningBriefItems,
  getSentMorningBrief,
} from "./storage/morning-brief-items.js";
import { listCognitionCoverage } from "./storage/coverage.js";
import { getOpenLoop, listOpenLoopLedger, listOpenLoops } from "./storage/open-loops.js";
import { readCognitionNotes } from "./storage/notes.js";
import { listRetiredLoops } from "./storage/retired-loops.js";
import {
  decisionVerdictsForRuns,
  listDecisionsForRecord,
  listDecisionsForRun,
  type CognitionDecisionRecord,
  type DecisionVerdict,
} from "./storage/decisions.js";
import { getCognitionRun, getCognitionRunsByIds, listCognitionRuns } from "./storage/run-queue.js";
import {
  listCognitionSpendDayTotals,
  cognitionSpendDay,
  getCognitionSpendDayTotal,
} from "./storage/spend.js";
import {
  FsCognitionTranscriptStore,
  type CognitionRunTranscript,
  type CognitionTranscriptCursor,
} from "./transcripts.js";
import {
  cognitionBudgetVerdict,
  type CognitionBudgetSettings,
  type CognitionBudgetVerdict,
} from "./cognition/budget.js";
import { brainAdminReads, type BrainAdminReads } from "./admin-reads.js";
import type {
  BootstrapTimeline,
  BootstrapTimelineReader,
  BootstrapBacklog,
  BootstrapBacklogReader,
  BootstrapSettingsView,
} from "./bootstrap-status.js";
import type Database from "better-sqlite3";

/** Today's background-cognition spend against whatever ceiling is set. */
export interface BrainBudgetStatus {
  settings: CognitionBudgetSettings;
  /** The local-day bucket the counters below belong to. */
  day: string;
  /**
   * What the ceiling is measured against: prompt + completion, undifferentiated.
   * Enforcement stays on this deliberately — a limit an operator sets has to be
   * a number they can predict, not one that moves with how well the prompt
   * cached that day.
   */
  usedTokens: number;
  usedRuns: number;
  /**
   * The same spend, split by what it actually costs.
   *
   * `cacheRead` is a SUBSET of `prompt`, not additional — the provider re-read
   * a prefix it already held, typically at a fraction of the price of fresh
   * input. Collapsing the two hides the largest cost lever this workload has:
   * on a corpus-wide backfill most of every prompt is a cached prefix, so a
   * flat token count reports a bill several times the real one and, worse,
   * barely moves when the hit rate collapses.
   */
  breakdown: {
    promptTokens: number;
    completionTokens: number;
    cacheReadTokens: number;
    cacheCreationTokens: number;
    /** `prompt - cacheRead`: the part that was genuinely read for the first time. */
    freshInputTokens: number;
    /** Cached share of prompt, 0..1. Null when nothing was read at all. */
    cacheHitRate: number | null;
  };
  verdict: CognitionBudgetVerdict;
}

export interface RunActivityReader {
  startedAtMs(id: string): number | null;
  runningIds?(): string[];
  bufferedWakes?(): number;
}

/**
 * The gateway's name for the document reference it serves on this wire. One
 * declaration, in core, because the CLI and the portal render the same shape
 * and a second copy here is how the two drift.
 */
export type CognitionAdminDocumentRef = CognitionDocumentRef;

function sourceType(sourceId: string): string | null {
  try {
    return parseSourceKey(sourceId).sourceType;
  } catch {
    return null;
  }
}

export class CognitionAdminQueryService {
  private readonly adminReads: BrainAdminReads;
  private readonly transcripts: FsCognitionTranscriptStore | null;

  /**
   * Approximately when this process started — this service is constructed as
   * the routes mount, within seconds of the lane composing its own origin.
   *
   * Exactness does not matter, because it is only consulted for the sliver of
   * time before the lane's first pass stamps `bootstrap_hold_since`. From that
   * moment the stamped instant is authoritative and this is unused, so the two
   * clocks cannot drift into disagreeing about a hold that is actually running.
   *
   * Supplied by the mount from the same injected clock the lane composes its
   * own origin from — never read from the wall, which the brain's clock
   * discipline forbids and a virtual-clock run would be broken by.
   */
  private readonly startedAt: number;

  /** Release only the transcript facade owned by this service, never the caller's DB. */
  async close(): Promise<void> {
    await this.transcripts?.close();
  }

  constructor(
    private readonly db: Database.Database,
    transcriptsDir: string | undefined,
    private readonly activity: RunActivityReader | undefined,
    startedAt?: number,
    reads?: Partial<BrainAdminReads>,
  ) {
    this.adminReads = brainAdminReads(db, reads);
    this.transcripts = transcriptsDir ? new FsCognitionTranscriptStore(transcriptsDir) : null;
    // Zero, not a wall-clock reading: the brain reads time only through its
    // injected clock, so that a virtual-clock run stays authoritative. A
    // caller that can supply the real origin passes it; absent one, an origin
    // in the distant past simply means "no boot hold", which is the safe
    // reading — it never invents a hold that is not happening.
    this.startedAt = startedAt ?? 0;
  }

  paginationRevision(scope: MutableListRevisionScope): number {
    return mutableListRevision(this.db, scope);
  }

  /** Run a page's revision read and row reads against one snapshot. */
  readListPage<T>(read: () => T): T {
    return readListPage(this.db, read);
  }

  async pulse(now: number, activityOnly = false) {
    const pulse = await this.adminReads.brainPulse(now, activityOnly);
    // Only the bounded active slots need a main-handle read. Sample them after
    // the worker returns so a run starting or stopping while it queues cannot
    // disappear from both live and queued work. The actor cannot change its
    // active set during this synchronous primary-key lookup.
    const runningRows = getCognitionRunsByIds(this.db, this.activity?.runningIds?.() ?? []).filter(
      (run) => run.status === "pending",
    );
    const runningDuePending = runningRows.filter((run) => run.nextAttemptAt <= now).length;
    return {
      ...pulse,
      counts: {
        ...pulse.counts,
        queuedRuns: Math.max(0, pulse.counts.queuedRuns - runningDuePending),
        // Accepted wakes have not reached the database yet.
        bufferedWakes: this.activity?.bufferedWakes?.() ?? 0,
      },
      runningRows,
    };
  }

  listLoops(options: Parameters<typeof listOpenLoops>[1]) {
    return listOpenLoops(this.db, options);
  }

  getLoop(id: string) {
    return getOpenLoop(this.db, id);
  }

  listLoopLedger(id: string, options?: Parameters<typeof listOpenLoopLedger>[2]) {
    return listOpenLoopLedger(this.db, id, options);
  }

  listLoopObservations(id: string, options?: Parameters<typeof listObservationsForLoop>[2]) {
    return listObservationsForLoop(this.db, id, options);
  }

  listRuns(options: Parameters<typeof listCognitionRuns>[1]) {
    return listCognitionRuns(this.db, options);
  }

  getRun(id: string) {
    return getCognitionRun(this.db, id);
  }

  listObservations(options: Parameters<typeof listObservations>[1]) {
    return listObservations(this.db, options);
  }

  getObservation(id: string) {
    return getObservation(this.db, id);
  }

  wouldPushLog(limit?: number) {
    return listWouldPushLog(this.db, limit);
  }

  observationOutcomes(limit?: number) {
    return listObservationOutcomes(this.db, limit);
  }

  /** One sent morning brief (or the latest) with its ranked items. */
  morningBrief(day?: string) {
    const sent = day ? getSentMorningBrief(this.db, day) : latestSentMorningBrief(this.db);
    const itemDay = sent?.day ?? day;
    return {
      sent,
      items: itemDay
        ? listMorningBriefItems(this.db, itemDay).map((item) => ({
            ...item,
            observation: getObservation(this.db, item.observationId),
          }))
        : [],
    };
  }

  listRetiredLoops(options: Parameters<typeof listRetiredLoops>[1]) {
    return listRetiredLoops(this.db, options);
  }

  listSpend(options: Parameters<typeof listCognitionSpendDayTotals>[1]) {
    return listCognitionSpendDayTotals(this.db, options);
  }

  listCoverage(options: Parameters<typeof listCognitionCoverage>[1]) {
    return listCognitionCoverage(this.db, options);
  }

  bootstrapProcessedCount(): number {
    return countBootstrapProcessed(this.db);
  }

  /**
   * What background cognition has spent today, against whatever ceiling is
   * set.
   *
   * Reported in tokens and runs and nothing else. Currency is deliberately
   * absent everywhere in the Brain: no first-party inference API exposes a
   * price, so any figure in money would be an unverifiable estimate standing
   * between the operator and a large spend — see the note on
   * `cognitionBudgetVerdict`.
   */
  budget(settings: CognitionBudgetSettings, now: number): BrainBudgetStatus {
    const total = getCognitionSpendDayTotal(this.db, cognitionSpendDay(now));
    const promptTokens = total?.promptTokens ?? 0;
    const cacheReadTokens = total?.cacheReadTokens ?? 0;
    return {
      settings,
      day: cognitionSpendDay(now),
      usedTokens: promptTokens + (total?.completionTokens ?? 0),
      usedRuns: total?.runs ?? 0,
      breakdown: {
        promptTokens,
        completionTokens: total?.completionTokens ?? 0,
        cacheReadTokens,
        cacheCreationTokens: total?.cacheCreationTokens ?? 0,
        // Clamped: a provider reporting more cached than prompted would
        // otherwise render as negative fresh input, which is not a thing.
        freshInputTokens: Math.max(0, promptTokens - cacheReadTokens),
        cacheHitRate: promptTokens > 0 ? cacheReadTokens / promptTokens : null,
      },
      verdict: cognitionBudgetVerdict(this.db, settings, now),
    };
  }

  /**
   * The retrospective lane's live state. `startedAt` is this process's start,
   * which is what the lane's boot hold is measured against.
   */
  async knowledgeDiscoveryState(
    settings: BootstrapSettingsView,
    now: number,
    budget?: CognitionBudgetSettings,
  ) {
    const { state, reason } = await this.adminReads.brainKnowledgeDiscoveryState(
      settings,
      now,
      budget,
    );
    return { state, reason };
  }

  knowledgeBootstrapStatus(
    settings: BootstrapSettingsView,
    now: number,
    budget?: CognitionBudgetSettings,
    full = true,
  ) {
    return this.adminReads.brainKnowledgeBootstrap(settings, now, budget, full);
  }

  private inventoryScan?: {
    key: string;
    result: ReturnType<BrainAdminReads["brainKnowledgeInventory"]>;
  };

  /** Share concurrent reads across tabs, never retain a completed snapshot. */
  knowledgeInventory(settings: BootstrapSettingsView, now: number) {
    const recent = settings.knowledgeRecentWindowMs ?? 30 * 86_400_000;
    const excluded = settings.excludedSources ?? [];
    const key = JSON.stringify([recent, settings.horizonMs, excluded]);
    if (this.inventoryScan?.key === key) return this.inventoryScan.result;
    const result = this.adminReads
      .brainKnowledgeInventory(recent, historyHorizonFloor(now, settings.horizonMs), excluded)
      .finally(() => {
        if (this.inventoryScan?.result === result) this.inventoryScan = undefined;
      });
    this.inventoryScan = { key, result };
    return result;
  }

  bootstrapStatus(settings: BootstrapSettingsView, now: number) {
    return this.adminReads.brainBootstrap(settings, { now, startedAt: this.startedAt });
  }

  /**
   * The backlog, off the main loop. Routed through here for the same reason
   * every other read is — a route holds no database knowledge — even though
   * the work itself happens on the io worker rather than this handle.
   */
  bootstrapBacklog(
    io: BootstrapBacklogReader,
    opts: { now: () => number; recencyWindowMs: number },
  ): Promise<BootstrapBacklog> {
    return readBootstrapBacklog(io, opts);
  }

  async knowledgeDiscoveryTimeline(
    io: BootstrapTimelineReader,
    opts: { now: () => number; horizonMs: number; excludedSources: readonly string[] },
  ): Promise<import("./knowledge/discovery-timeline.js").KnowledgeDiscoveryTimeline> {
    if (!io.knowledgeDiscoveryByMonth) throw new Error("Discovery timeline IO unavailable");
    const now = opts.now;
    const months = await io.knowledgeDiscoveryByMonth(
      historyHorizonFloor(now(), opts.horizonMs),
      opts.excludedSources,
    );
    return { mode: "knowledge", months, computedAt: now() };
  }

  /** The corpus month by month, off the main loop. See `bootstrapBacklog`. */
  bootstrapTimeline(
    io: BootstrapTimelineReader,
    opts: { now: () => number; recencyWindowMs: number },
  ): Promise<BootstrapTimeline> {
    return readBootstrapTimeline(io, opts);
  }

  listTemporal(options: Parameters<typeof listTemporalAnnotations>[1]) {
    return listTemporalAnnotations(this.db, options);
  }

  temporalStats() {
    return temporalAnnotationStats(this.db);
  }

  readNotes(): string {
    return readCognitionNotes(this.db);
  }

  /** The worth-gate verdict of each listed run that has one. */
  decisionVerdicts(runIds: readonly string[]): Map<string, DecisionVerdict> {
    return decisionVerdictsForRuns(this.db, runIds);
  }

  /** Every decision-model judgement made for one run, oldest first. */
  decisionsForRun(runId: string): CognitionDecisionRecord[] {
    return this.db.transaction(() =>
      listDecisionsForRun(this.db, runId).map((decision) =>
        areDecisionSourcesReadable(this.db, decision)
          ? decision
          : { ...decision, requestJson: null, responseJson: null, error: null },
      ),
    )();
  }

  decisionInput(id: string) {
    return this.db.transaction(() => {
      const decision = this.db
        .prepare<[string], { documentId: string | null; subjectDocumentId: string | null }>(
          "SELECT document_id AS documentId,subject_document_id AS subjectDocumentId FROM cognition_decisions WHERE id=?",
        )
        .get(id);
      if (!decision) throw new NotFoundError("Decision not found");
      const readable = areDecisionSourcesReadable(this.db, decision);
      const input = readable
        ? readDecisionPayload(this.db, id)
        : { availability: "unavailable" as const, request: null, response: null, error: null };
      return {
        input,
        ...(readable && input.availability === "unavailable"
          ? { retained: readRetainedDecisionInput(this.db, id) }
          : {}),
      };
    })();
  }

  decisionSubjectRefs(decisions: readonly CognitionDecisionRecord[]): CognitionAdminDocumentRef[] {
    return this.db.transaction(() =>
      this.documentRefs([
        ...new Set(
          decisions
            .filter((decision) => areDecisionSourcesReadable(this.db, decision))
            .flatMap((decision) =>
              decision.subjectDocumentId === null ? [] : [decision.subjectDocumentId],
            ),
        ),
      ]),
    )();
  }

  knowledgeDecisionsForRun(runId: string) {
    return listKnowledgeDecisionsForRun(this.db, runId);
  }

  documentRefs(docIds: readonly string[]): CognitionAdminDocumentRef[] {
    const found = getDocumentTitlesAndSources(this.db, [...docIds]);
    return docIds.map((id) => {
      const doc = found.get(id);
      return doc
        ? { id, title: doc.title, sourceType: sourceType(doc.sourceId) }
        : { id, title: null, sourceType: null };
    });
  }

  sourceType(sourceId: string): string | null {
    return sourceType(sourceId);
  }

  personRefs(refs: readonly string[]) {
    return displayPersonRefs(this.db, refs);
  }

  provenance(runId: string) {
    return artifactProvenance(this.db, runId);
  }

  /** The decision model's salience judgements of one observation, newest first. */
  observationDecisions(observationId: string): CognitionDecisionRecord[] {
    return this.db.transaction(() =>
      listDecisionsForRecord(this.db, "observation-salience", observationId, 20).map((decision) =>
        areDecisionSourcesReadable(this.db, decision)
          ? decision
          : { ...decision, requestJson: null, responseJson: null, error: null },
      ),
    )();
  }

  activityReader(): RunActivityReader | undefined {
    return this.activity;
  }

  transcriptRef(fileName: string) {
    return this.transcripts?.ref(fileName) ?? null;
  }

  listTranscripts(options: { limit: number; before?: CognitionTranscriptCursor; runId?: string }) {
    return (
      this.transcripts?.listPageWithStatus(options) ??
      Promise.resolve({ items: [], indexComplete: true })
    );
  }

  listTranscriptsForRun(runId: string) {
    return (
      this.transcripts?.listForRunWithStatus(runId) ??
      Promise.resolve({ items: [], indexComplete: true })
    );
  }

  transcriptDecision(transcript: CognitionRunTranscript) {
    const decision = summarizeCognitionTranscript(transcript);
    if (
      decision.kind !== "synthesis" ||
      !this.db
        .prepare("SELECT 1 FROM sqlite_master WHERE name='knowledge_batches' AND type='table'")
        .get()
    )
      return decision;
    const docs = this.db
      .prepare<[string], { id: string }>(
        `SELECT DISTINCT w.subject_id AS id FROM knowledge_batches b
      JOIN knowledge_work w ON w.batch_id=b.id JOIN documents d ON d.id=w.subject_id
      WHERE b.run_id=? AND w.subject_kind='source' ORDER BY w.subject_id`,
      )
      .all(decision.runId);
    return { ...decision, docIds: docs.map((doc) => doc.id) };
  }

  loadTranscript(fileName: string): Promise<CognitionRunTranscript> {
    if (!this.transcripts) {
      return Promise.reject(Object.assign(new Error("transcript not found"), { code: "ENOENT" }));
    }
    return this.transcripts.loadAsync(fileName);
  }
}
