// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Assembly of the Brain proper — the three seams the run driver
 * takes (`buildTools` / `promptBuilder` / `systemPrompt`), filled with
 * the real toolset and prompts.
 *
 * Toolset contract: the background Brain gets an explicit ALLOW-LIST
 * of the interactive Omnesis agent's read tools
 * ({@link COGNITION_INTERACTIVE_TOOLS}) — the read set the system prompt
 * advertises plus `plan` — combined with the Brain's own
 * loop/brief/notes/schedule tools. It is an allow-list, not a denylist:
 * the full interactive registry is built and then filtered down to the
 * named tools, so any interactive-only tool (present or future) is
 * excluded by construction rather than by a carve-out that can drift.
 * The annotation/citation tools (`annotate`, `cite_record`) are the
 * reason this matters — they belong to interactive user sessions, where
 * their results materialize into `document_links` through the
 * omnesis-chat conversation-upsert path; a background transcript run has
 * no such path, so those tools would silently evaporate their output and
 * waste tokens. Trigger management and sub-agent delegation are excluded
 * the same way.
 *
 * `createCognitionRuntime` is the production wiring (gateway
 * collaborators → ports → toolset); `buildCognitionToolset` is the pure
 * composition seam tests drive with fake ports.
 */

import { buildBuiltinTools, PlanStore, type ToolHandle, type ToolPorts } from "@omnesis/agent";
import { experimentalVisible, type EntailCapability, type Logger } from "@omnesis/core";
import { labFeatureEnabled } from "../../lab/store.js";
import { withTaskTemporalPolicy } from "../../agent/lab-temporal-policy.js";
import { brainTasksAllowed, isolateTaskTools, isTaskRun } from "../task-isolation.js";
import {
  parseCognitionSynthesisRunPayload,
  parseCognitionDataRunPayload,
  parseCognitionBootstrapRunPayload,
  parseCognitionDailyRunPayload,
  parseCognitionDigestRunPayload,
  parseCognitionMergeAdjudicationRunPayload,
  runScopeLoopId,
} from "../run-payloads.js";
import { buildKnowledgeTools } from "../knowledge/tools.js";
import { knowledgeSourceRevisionSql } from "../knowledge/source-revision.js";
import { isKnowledgeEvidenceReadable } from "../knowledge/storage-source-fence.js";
import { createKnowledgeSourceReadGuard } from "../knowledge/source-read-receipts.js";
import {
  knowledgeMirrorSearch,
  pageReviewQueue,
  withRelatedPageHints,
} from "../knowledge/related-knowledge.js";
import { isParallelKnowledgeRun } from "../storage/run-queue.js";
import { buildMaintenanceCanonicalTools } from "../knowledge/canonical-tool-fence.js";
import { isGrantedMutation } from "../cognition/authority.js";
import { cognitiveWorkflowIdForRun } from "../cognition/workflows.js";
import { RecentComparisons } from "../reflection/recent.js";
import { planReflection } from "../reflection/plan.js";
import { reflectionTools } from "../reflection/tools.js";

import { runWithPriority } from "../../priority.js";
import { createGatewayTemporalPort } from "../../enrichment/temporal/interactive-temporal-port.js";
import { TemporalQueryService } from "../../enrichment/temporal/temporal-query-service.js";
import { createGatewayEntityContextPort } from "../../domain/cognitive-graph/interactive-entity-context-port.js";
import { readCognitionNotes } from "../storage/notes.js";
import { temporalPair } from "../reconcile/temporal-pair.js";
import { liveContradictionMembers } from "../reconcile/collision-candidates.js";
import { createTemporalReview, type TemporalReview } from "../reconcile/temporal-review.js";
import { resolveSelfMemory } from "../self-memory.js";
import { fetchSelfPersonId } from "../../domain/InteractionScoreService.js";
import { buildMergeAdjudicationTool } from "../merge-adjudication.js";
import { currentEvidenceFingerprint, getMergeCandidateById } from "../../merge-candidates.js";
import { getOpenLoop } from "../storage/open-loops.js";
import { OPEN_LOOP_SOURCE_ID } from "../open-loop-source/source-meta.js";
import { systemClock, type ClaimedCognitionRun, type Clock } from "../storage/types.js";
import { resolveAddressedEntries } from "../addressed-entry-context.js";
import { KNOWLEDGE_CONTEXT_READS, type KnowledgeContextReads } from "../knowledge/context-reads.js";
import { directReadPort } from "../../scheduler/read-port.js";
import { recheckObservations } from "../observations/recheck.js";
import {
  buildMorningBriefSendTool,
  recoverMorningDeliveries,
} from "../observations/morning-brief.js";
import { morningBriefSent, morningSelectionCurrent } from "../storage/morning-brief-items.js";
import { createBrainSourceFence, type BrainSourceFence } from "../source-exclusion.js";
import { KnowledgeDependencyReceipts } from "../knowledge/dependency-receipts.js";
import { decisionPayloadErasureGeneration } from "../decision-payload.js";
import { readDigestInputs } from "./digest-inputs.js";
import { morningTaskLinesCurrent, type MorningTaskLines } from "./delta-prime.js";
import { PersonProfileReads } from "./person-profile-reads.js";
import {
  existingPageCitations,
  fenceExcludedDocumentArguments,
  fenceReadPorts,
  fenceTemporalReader,
} from "./source-fence.js";
import {
  buildCognitionOwnTools,
  COGNITION_MUTATING_TOOL_NAMES,
  type AnnotationToolDeps,
  type CognitionToolDeps,
  type CognitionWriteOps,
} from "./tools.js";
import {
  loadNearbyTimelineContext,
  type NearbyTimelineContext,
} from "./nearby-timeline-context.js";
import { morningOriginals } from "./morning-originals.js";
import { documentIdsOf, loadDigestHorizon, localTimeZone } from "./digest-horizon.js";
import {
  buildCognitionRunPrompt,
  buildCognitionSystemPrompt,
  buildNoticingSystemPrompt,
  buildCognitionWorkflowInstructions,
} from "./prompts.js";
import { RunConsumptionTracker } from "./consumption.js";
import { createOpenLoopMirror, type OpenLoopMirror } from "./mirror.js";
import type { KnowledgeEngine } from "../knowledge/engine.js";
import type { KnowledgeService } from "../knowledge/service.js";
import type { PersonLookupGate } from "../../domain/person-lookup.js";
import type { ObservationScoringInput, ObservationScoringResult } from "../observations/noting.js";
import type { MorningBriefSenderDeps } from "../observations/morning-brief.js";
import type { ObservationRecheckDeps } from "../observations/recheck.js";
import type Database from "better-sqlite3";
import type { AnalyticsDb } from "../../analytics-db.js";
import type { SearchPipeline } from "../../search/pipeline.js";
import type { SyncStatusRegistry } from "../../sync-status.js";
import type { WriteGate } from "../../write-gate.js";
import type { DerivationStage } from "../../domain/DocumentDerivation.js";
import type { ResolvedBrainSettings } from "../config.js";
import type { CognitionRunDriverDeps, CognitionRunExecutionContext } from "../run-driver.js";
import type { RecordCheck } from "../record-check/check.js";
import type { TaskChecks } from "../tasks/task-checks.js";
import type { InterestLookup } from "../interest/engine.js";
import type { TaskProposeGate } from "../tasks/task-propose.js";
import type { TemporalStoreReads } from "../../enrichment/temporal/temporal-store-window.js";

type Db = Database.Database;

/** Injectable run-driver seams backed by the cognition runtime. */
export interface CognitionRuntime {
  buildTools: (run: ClaimedCognitionRun, context?: CognitionRunExecutionContext) => ToolHandle[];
  preflight?: CognitionRunDriverDeps["preflight"];
  /** A completed run that left required work undone fails with this reason and retries. */
  validateRun?: (
    run: ClaimedCognitionRun,
    context?: CognitionRunExecutionContext,
  ) => Promise<string | null>;
  promptBuilder: (run: ClaimedCognitionRun) => string | Promise<string>;
  systemPrompt: (run?: ClaimedCognitionRun) => Promise<string>;
  /**
   * Build ONLY the Brain's own mutating tools (open loops, observations, notes,
   * schedule, annotate, temporal annotation), stamped with `runId` as their
   * `created_by_run`. The top-level interactive agent augments its read
   * registry with these so user-provided facts can be written straight into the
   * substrate; the run id (`interactive_<conversationId>`) marks the provenance
   * distinctly. No base read tools (the interactive registry already carries
   * them), no per-run seed docs / triggering loop (an interactive turn is
   * user-driven, not scoped to a single datum). Guardrails live at the tool
   * boundary, so reuse is safe.
   */
  buildOwnTools: (runId: string) => ToolHandle[];
}

/**
 * The interactive Omnesis tools the background Brain is allowed to
 * have: the read set the Brain system prompt advertises
 * (`prompts.ts`) plus `plan`. An allow-list, not a denylist —
 * {@link buildCognitionToolset} builds the full interactive registry and
 * keeps only these names, so any interactive-only tool (annotation and
 * citation — `annotate_many` / `cite_record` — trigger management, sub-agent
 * delegation, or any added later) is excluded by construction. Extend
 * this set only to grant the background agent a genuinely new read tool.
 */
export const COGNITION_INTERACTIVE_TOOLS: ReadonlySet<string> = new Set([
  "search_many",
  "fetch_many",
  "trace_connections",
  "run_sql",
  "lookup_people",
  "lookup_document_by_url",
  "plan",
  // Read-only temporal lookup — shared with the interactive agent (only the
  // LLM-owned annotation mutation surface is a Brain own tool).
  "temporal_query",
  // Read-only cognitive reap — shared with the interactive agent.
  "entity_context",
]);

export interface CognitionToolsetDeps {
  personProfileReads?: PersonProfileReads;
  db: Db;
  writeGate: CognitionWriteOps;
  /**
   * The interactive agent's tool ports. The full registry is built from
   * these and then filtered to {@link COGNITION_INTERACTIVE_TOOLS}, so
   * only the allow-listed read tools ever survive — however many ports
   * the caller wires. A `subagent` or `record` port passed here yields no
   * tool, because its tool name is not on the list.
   */
  basePorts: ToolPorts;
  /**
   * Plan store for the `plan` tool. Omit to get a fresh one per toolset
   * build — right for background runs, where each run is its own session
   * and per-session plan state must not accumulate across runs.
   */
  planStore?: PlanStore;
  mirror: OpenLoopMirror;
  getNotesMaxBytes: () => number;
  clock: Clock;
  idGen?: () => string;
  log: Logger;
  /** Advertise experimental surfaces to the Brain (default: gateway mode). */
  experimental?: boolean;
  /**
   * Body characters one `fetch_many` read returns per document unless the run
   * names a range; longer bodies are paged. Omitted, whole bodies are returned.
   */
  documentReadChars?: number;
  /**
   * Live config knobs for `open_loop_search`'s identity reconcile pass. Read
   * per toolset build so a config change takes on the next run. Omitted by
   * pure-composition unit tests — identity then falls back to person + link
   * signals with the graph-service default fanout (deadline signal off).
   */
  getReconcileSettings?: () => { neighborFanout: number; deadlineWindowMs: number };
  /**
   * Live annotation knobs, read per toolset build. Omitted by pure-
   * composition unit tests → the `annotate_durable` tool stays absent.
   */
  getAnnotationSettings?: () => {
    enabled: boolean;
    confidenceCeiling: number;
    basisCeilings: { quoted: number; inferred: number; synthesized: number };
    confidenceFloor: number;
    personProfileBudget?: { maxFacts: number; maxCharacters: number };
  };
  /**
   * Resolve the entailment verifier for the annotation firewall (fresh per
   * call — the gateway-level service caches per assignment signature).
   * Omitted, or resolving to null (role unset), the gate is absent and
   * annotation writes are unchanged.
   */
  getEntailmentVerifier?: (signal?: AbortSignal) => Promise<EntailCapability | null>;
  /**
   * Whether a verified Brain change to the user's own task applies directly,
   * read per toolset build. Omitted, every such change is a proposal.
   */
  getTaskAutoApply?: () => boolean;
  /** Decision-model checks on Brain writes to the user's own tasks. Omitted, none run. */
  taskChecks?: TaskChecks;
  /** The gate on new suggestions. Omitted, every suggestion is offered. */
  taskPropose?: TaskProposeGate;
  /** The owner's past reactions, read by the gates on tasks. Omitted, they judge without them. */
  interest?: InterestLookup;
  validateAnnotationEvidence?: AnnotationToolDeps["validateAnnotationEvidence"];
  /**
   * The record check, bound per background run to the lanes it covers.
   * Omitted, every new annotation is saved unchecked.
   */
  recordCheck?: RecordCheck;
  /**
   * Scores a new observation for one run (decision model + "would have
   * pushed"). Omitted (no decision model, unit tests) observations are
   * stored unscored.
   */
  createObservationScorer?: (
    runId: string,
    sourceFence?: BrainSourceFence,
  ) => (input: ObservationScoringInput) => Promise<ObservationScoringResult>;
  /**
   * Sources excluded from the Brain, for a background run: their documents
   * never seed it or reach its outcome judgments. Omitted, nothing is excluded.
   */
  sourceFence?: BrainSourceFence;
}

/**
 * The documents a run reconciles from — its `seedDocIds`. A `data` run seeds
 * from its datum; a loop-scoped check (decay or a `time_based` tied to a
 * loop) seeds from that loop's documents so it re-reconciles the loop's
 * neighbourhood. Maintenance uses its bounded current source work; other kinds have no seeds,
 * and `open_loop_search` stays lexical + semantic.
 */
function cognitionSeedDocIds(
  db: Db,
  run: ClaimedCognitionRun,
  fence: BrainSourceFence | undefined,
): string[] {
  const seeds = unfencedSeedDocIds(db, run);
  if (!fence || seeds.length === 0) return seeds;
  const excluded = fence.excludedDocuments(seeds);
  return excluded.size ? seeds.filter((id) => !excluded.has(id)) : seeds;
}

function unfencedSeedDocIds(db: Db, run: ClaimedCognitionRun): string[] {
  const data = parseCognitionDataRunPayload(run.payload);
  if (data) return [data.docId];
  const boot = parseCognitionBootstrapRunPayload(run.payload);
  if (boot) return [boot.docId];
  const maintenance = parseCognitionSynthesisRunPayload(run.payload);
  if (maintenance?.focus === "knowledge-maintenance" && maintenance.batchId) {
    // Current run-owned source work only: no corpus-wide or another batch's
    // neighborhood. Recomputed by the tool dependency getter before each read.
    return db.transaction(() =>
      db
        .prepare<[string, string], { id: string }>(
          `
      SELECT DISTINCT d.id FROM knowledge_batches b
      JOIN knowledge_work w ON w.batch_id=b.id AND w.subject_kind='source'
      JOIN documents d ON d.id=w.subject_id AND ${knowledgeSourceRevisionSql()}=w.input_revision
      WHERE b.id=? AND b.run_id=? AND b.status IN ('pending','running')
      AND NOT EXISTS (SELECT 1 FROM knowledge_cascade_jobs j WHERE j.kind='purge'
        AND j.target_kind='source' AND j.target_id=d.id)
      ORDER BY d.id LIMIT 32`,
        )
        .all(maintenance.batchId!, run.id)
        .filter((row) => isKnowledgeEvidenceReadable(db, row.id))
        .map((row) => row.id),
    )();
  }
  const loopId = runScopeLoopId(run.payload);
  if (loopId !== undefined) {
    const loop = getOpenLoop(db, loopId);
    if (loop) return loop.docs;
  }
  return [];
}

/** Compose the full per-run toolset: allow-listed read tools + the Brain's own. */
export function buildCognitionToolset(
  deps: CognitionToolsetDeps,
  run: ClaimedCognitionRun,
  opts: { consumption?: RunConsumptionTracker; temporalReview?: TemporalReview } = {},
): ToolHandle[] {
  // Build the full interactive registry, then keep only the allow-listed
  // read tools. Filtering the assembled handles — rather than trusting
  // the caller to withhold ports — is the single, drift-proof gate: an
  // interactive-only tool (annotate / cite_record / subagent) is dropped
  // here even if its port is wired.
  const base = buildBuiltinTools({
    ports: deps.basePorts,
    planStore: deps.planStore ?? new PlanStore(),
    experimental: deps.experimental ?? experimentalVisible(),
    imageUnderstanding: () => labFeatureEnabled(deps.db, "imageUnderstanding"),
    // The Brain reconciles against facts and its own annotations; the date
    // mentions of the documents it reads are a lead it asks for by name.
    temporalDefaultOrigins: ["projection", "annotation"],
    ...(deps.documentReadChars === undefined ? {} : { documentReadChars: deps.documentReadChars }),
  }).filter((t) => COGNITION_INTERACTIVE_TOOLS.has(t.name));
  // The loop this run is itself scoped to (a loop-scoped time_based / decay
  // check), so `schedule_agent_run` can auto-attach it to a follow-up check.
  const triggeringLoopId = runScopeLoopId(run.payload);
  const checkRecord = deps.recordCheck?.forRun(run, { autonomousWithdrawals: true }) ?? null;
  const own = buildCognitionOwnTools({
    ...ownToolsInput(deps, {
      runId: run.id,
      seedDocIds: [],
      ...(triggeringLoopId !== undefined ? { triggeringLoopId } : {}),
      ...(opts.consumption ? { consumption: opts.consumption } : {}),
    }),
    ...(checkRecord ? { checkRecord } : {}),
    noticing: cognitiveWorkflowIdForRun(run.kind, run.payload) === "noticing",
    ...(opts.temporalReview ? { temporalReview: opts.temporalReview } : {}),
    singleDatum: run.kind === "data" || run.kind === "bootstrap",
    get seedDocIds() {
      return cognitionSeedDocIds(deps.db, run, deps.sourceFence);
    },
  });
  // A merge-adjudication run gets its one dedicated verdict tool, scoped to
  // the run's own candidate. Background runs only — the interactive own-tools
  // path never carries it.
  if (run.kind === "merge_adjudication") {
    const payload = parseCognitionMergeAdjudicationRunPayload(run.payload);
    if (payload) {
      // Capture the evidence now, alongside the prompt that presents it, so
      // the verdict is stamped against what the model was actually shown.
      const candidate = getMergeCandidateById(deps.db, payload.candidateId);
      own.push(
        buildMergeAdjudicationTool({
          db: deps.db,
          writeGate: deps.writeGate,
          runId: run.id,
          candidateId: payload.candidateId,
          ...(candidate
            ? { judgedEvidenceFingerprint: currentEvidenceFingerprint(candidate) }
            : {}),
          log: deps.log,
        }),
      );
    }
  }
  // Mutation authority, enforced rather than requested. Each workflow declares
  // which artifacts it may write; every other mutating verb is dropped, so a
  // run cannot call one however its prompt drifts. Reads are untouched — a
  // background run that cannot look widely reasons badly, and reading leaves
  // nothing behind.
  //
  // A tool is kept when it is a read (`mutates` unset) or an explicitly
  // granted mutation. Keying on the tool's own `mutates` flag rather than on
  // a separate name list means a mutating tool added later is withheld until
  // it is granted, instead of being allowed by omission.
  return [...base, ...withGrantedMutationsOnly(own, run)];
}

/**
 * Drop every mutating tool the run's workflow was not granted.
 *
 * Exported so the late-attached tools — the ones the runtime appends after the
 * toolset is composed — pass through the same gate rather than around it.
 */
export function withGrantedMutationsOnly(
  tools: ToolHandle[],
  run: ClaimedCognitionRun,
): ToolHandle[] {
  const workflowId = cognitiveWorkflowIdForRun(run.kind, run.payload);
  return tools.filter((t) => t.mutates !== true || isGrantedMutation(workflowId, t.name));
}

/**
 * Assemble the {@link CognitionToolDeps} for `buildCognitionOwnTools` from the
 * toolset deps + the per-invocation `runId` / `seedDocIds` / optional
 * `triggeringLoopId`. One place so the full-toolset and interactive-own paths
 * can't drift on which settings they thread through.
 */
function ownToolsInput(
  deps: CognitionToolsetDeps,
  opts: {
    runId: string;
    seedDocIds: readonly string[];
    triggeringLoopId?: string;
    consumption?: RunConsumptionTracker;
  },
): CognitionToolDeps {
  const reconcile = deps.getReconcileSettings?.();
  const annotations = deps.getAnnotationSettings?.();
  return {
    tasksEnabled: () => labFeatureEnabled(deps.db, "tasks"),
    db: deps.db,
    personProfileReads: deps.personProfileReads,
    writeGate: deps.writeGate,
    searchPort: deps.basePorts.search,
    ...(deps.basePorts.temporal ? { temporalPort: deps.basePorts.temporal } : {}),
    mirror: deps.mirror,
    getNotesMaxBytes: deps.getNotesMaxBytes,
    clock: deps.clock,
    runId: opts.runId,
    seedDocIds: opts.seedDocIds,
    ...(deps.sourceFence ? { sourceFence: deps.sourceFence } : {}),
    ...(deps.createObservationScorer
      ? { scoreObservation: deps.createObservationScorer(opts.runId, deps.sourceFence) }
      : {}),
    ...(reconcile
      ? {
          reconcileNeighborFanout: reconcile.neighborFanout,
          reconcileDeadlineWindowMs: reconcile.deadlineWindowMs,
        }
      : {}),
    ...(annotations
      ? {
          annotationsEnabled: annotations.enabled,
          annotationConfidenceCeiling: annotations.confidenceCeiling,
          annotationBasisCeilings: annotations.basisCeilings,
          annotationConfidenceFloor: annotations.confidenceFloor,
          personProfileBudget: annotations.personProfileBudget,
        }
      : {}),
    ...(deps.validateAnnotationEvidence
      ? { validateAnnotationEvidence: deps.validateAnnotationEvidence }
      : {}),
    ...(deps.getEntailmentVerifier
      ? { getEntailmentVerifier: deps.getEntailmentVerifier, backgroundEntailmentRechecks: true }
      : {}),
    ...(deps.getTaskAutoApply ? { taskAutoApply: deps.getTaskAutoApply() } : {}),
    ...(deps.taskChecks ? { taskChecks: deps.taskChecks } : {}),
    ...(deps.taskPropose ? { taskPropose: deps.taskPropose } : {}),
    ...(deps.interest ? { interest: deps.interest } : {}),
    ...(opts.triggeringLoopId !== undefined ? { triggeringLoopId: opts.triggeringLoopId } : {}),
    ...(opts.consumption ? { consumption: opts.consumption } : {}),
    ...(deps.idGen ? { idGen: deps.idGen } : {}),
    log: deps.log,
  };
}

/**
 * The Brain's own MUTATING tools stamped with an interactive-origin
 * `runId`, for a TOP-LEVEL interactive session (never a sub-agent). Filtered to
 * the mutating set: the interactive registry already carries its own read tools
 * (search/fetch/loop-read), so only the write surface is added — a user-provided
 * fact flows straight into the substrate. Reuses the exact
 * `buildCognitionOwnTools` implementations, so the boundary guardrails hold
 * whether the writer is the background agent or a user-driven chat.
 */
export function buildCognitionInteractiveOwnTools(
  deps: CognitionToolsetDeps,
  runId: string,
): ToolHandle[] {
  // The mutating verbs, plus annotation_search: the reconcile-before-record
  // discipline (search what you already believe, then revise/supersede by id)
  // needs the read verb wherever the write verbs are callable — revise/retract
  // take an annotation id that no other interactive surface exposes.
  //
  // Consumption provenance runs here too, with a fresh per-toolset tracker
  // seeded only by annotation_search — the interactive session's other prior
  // surfaces live outside this module's reach, and search-then-write is the
  // dominant interactive pattern.
  return buildCognitionOwnTools({
    ...ownToolsInput(deps, {
      runId,
      seedDocIds: [],
      consumption: new RunConsumptionTracker(),
    }),
    // User-directed memory remains available when background annotation
    // creation is disabled. Its search shares this toolset's consumption tracker.
    annotationsEnabled: true,
  }).filter((t) => COGNITION_MUTATING_TOOL_NAMES.has(t.name) || t.name === "annotation_search");
}

export interface CognitionRuntimeDeps {
  knowledge?: { service: KnowledgeService; engine: KnowledgeEngine };
  db: Db;
  writeGate: WriteGate;
  searchPipeline: SearchPipeline;
  syncStatus: SyncStatusRegistry;
  analyticsDb: AnalyticsDb;
  /** index.db handle for the deleted-mirror chunk cascade. Optional. */
  indexDb?: Db;
  /**
   * Read-worker gate for `lookup_people`. Wired, the background agent's person
   * lookups run off the main event loop at BACKGROUND priority (so they never
   * jump ahead of interactive traffic); absent, they run synchronously.
   */
  personLookupGate?: PersonLookupGate;
  /**
   * Read worker for the store half of the background agent's temporal reads.
   * Wired, they run off the main event loop at BACKGROUND priority; absent,
   * they run synchronously.
   */
  temporalStoreReads?: TemporalStoreReads;
  /** Read worker for the orientation page a run opens with; absent, it is read on `db`. */
  knowledgeContextReads?: KnowledgeContextReads;
  getSettings: () => ResolvedBrainSettings;
  /** Entailment verifier resolver for the annotation firewall. Optional. */
  getEntailmentVerifier?: (signal?: AbortSignal) => Promise<EntailCapability | null>;
  validateAnnotationEvidence?: AnnotationToolDeps["validateAnnotationEvidence"];
  /** The record check on new background annotations. Optional — absent saves them unchecked. */
  recordCheck?: RecordCheck;
  /** Decision-model checks on Brain writes to the user's own tasks. Optional. */
  taskChecks?: TaskChecks;
  /** The gate on new suggestions. Optional. */
  taskPropose?: TaskProposeGate;
  /** The owner's past reactions, read by the gates on tasks. Optional. */
  interest?: InterestLookup;
  /**
   * The observation pipeline: the morning recheck's judgement seams, the
   * note-time scorer and the morning brief sender. Absent (storage-only
   * tests) observations are stored unscored and the morning run sends
   * nothing.
   */
  observations?: {
    recheck: Omit<ObservationRecheckDeps, "db" | "clock" | "log">;
    createScorer: NonNullable<CognitionToolsetDeps["createObservationScorer"]>;
    sender: Omit<MorningBriefSenderDeps, "db" | "clock" | "log">;
  };
  policyStore?: { get(): Promise<{ revision: string }> };
  /** Derivation stages whose producer is running — see CognitionRunPromptDeps. */
  activeDerivationStages?: () => readonly DerivationStage[];
  /**
   * The operator's `OMNESIS.md`, re-read per run so an edit reaches the next
   * one without a restart. Absent on a gateway with no config directory.
   */
  getOperatorInstructions?: () => string;
  getLocale?: () => import("@omnesis/core/i18n").SupportedLocale;
  clock?: Clock;
  log: Logger;
}

/**
 * Wrap a {@link PersonLookupGate} so every enqueue runs inside a
 * `runWithPriority("background")` scope — the io task defaults to `user`
 * priority, and the background Brain must not jump its person lookups
 * ahead of interactive requests on the shared read-worker pool.
 *
 * Exported for the QoS-contract test: this demotion is the load-bearing
 * guarantee that background person lookups can't preempt interactive traffic,
 * so it is proven directly rather than left to inspection.
 */
export function backgroundLookupGate(gate: PersonLookupGate): PersonLookupGate {
  return {
    lookupPeople: async (query, limit, opts) =>
      runWithPriority("background", () => gate.lookupPeople(query, limit, opts)),
  };
}

/** The same demotion as {@link backgroundLookupGate}, for temporal store reads. */
export function backgroundTemporalStoreReads(reads: TemporalStoreReads): TemporalStoreReads {
  return {
    temporalStoreWindow: async (request) =>
      runWithPriority("background", () => reads.temporalStoreWindow(request)),
  };
}

/** Production wiring: gateway collaborators → the driver's three seams. */
export async function createCognitionRuntime(
  deps: CognitionRuntimeDeps,
): Promise<CognitionRuntime> {
  const clock = deps.clock ?? systemClock;
  // Background runs read temporal windows at BACKGROUND priority, for the
  // same reason as their person lookups.
  const knowledgeContextReads =
    deps.knowledgeContextReads ?? directReadPort(KNOWLEDGE_CONTEXT_READS, deps.db);
  const temporalStoreReads = deps.temporalStoreReads
    ? backgroundTemporalStoreReads(deps.temporalStoreReads)
    : undefined;
  // Ports and the index-write-gate import stay lazy so the (heavy) agent
  // ports module only enters the graph when the feature is active — this
  // module itself is lazy-loaded by bootBriefs for the same reason.
  const [ports, indexGate] = await Promise.all([
    import("../../agent/ports.js"),
    deps.indexDb ? import("../../indexer/index-write-gate.js") : Promise.resolve(null),
  ]);

  const basePorts: ToolPorts = {
    search: ports.createGatewaySearchPort(
      deps.searchPipeline,
      deps.syncStatus,
      deps.db,
      undefined,
      true,
      "background",
    ),
    document: ports.createGatewayDocumentPort(deps.db, deps.syncStatus, {
      graphContext: deps.searchPipeline.agentSearchV2Enabled,
      requireCitationRead: true,
      allowVerifiedAnswers: false,
    }),
    documentByUrl: ports.createGatewayDocumentByUrlPort(deps.db, deps.syncStatus),
    trail: ports.createGatewayTrailPort(deps.db, deps.analyticsDb, {
      graphContext: deps.searchPipeline.agentSearchV2Enabled,
    }),
    sql: ports.createGatewaySqlPort(deps.analyticsDb),
    record: ports.createGatewayRecordPort(deps.db, deps.analyticsDb),
    // Background runs enqueue `lookup_people` at BACKGROUND priority so they
    // never preempt interactive traffic on the read-worker pool. Absent a gate,
    // the port falls back to a synchronous main-thread assembly.
    person: ports.createGatewayPersonPort(
      deps.db,
      deps.personLookupGate ? { lookupGate: backgroundLookupGate(deps.personLookupGate) } : {},
    ),
    // Read-only temporal lookup — surfaced as `temporal_query` via the
    // allow-list, so the background agent can reconcile annotations with
    // source-owned projections and prior annotations.
    temporal: withTaskTemporalPolicy(
      createGatewayTemporalPort(
        deps.db,
        deps.analyticsDb,
        undefined,
        temporalStoreReads ? { storeReads: temporalStoreReads } : {},
      ),
      deps.db,
    ),
    // Read-only cognitive reap — surfaced as `entity_context` via the allow-list,
    // so the background agent can pull an entity's linked neighbourhood in one call.
    entityContext: createGatewayEntityContextPort(deps.db),
    // The read ports available to the background agent. The `subagent`
    // port is not wired: delegation from a background run is future work.
    // Which of these ports surface as tools is decided by the allow-list in
    // buildCognitionToolset, not by this set: `record` is wired, but its
    // only tool (`cite_record`) is interactive-only and off the list, so
    // it never reaches the background agent.
  };

  const indexWriteGate =
    indexGate && deps.indexDb ? indexGate.directIndexWriteGate(deps.indexDb) : null;
  const mirror = createOpenLoopMirror({
    db: deps.db,
    writeGate: deps.writeGate,
    ...(indexWriteGate
      ? { deleteIndexChunks: (docIds: string[]) => indexWriteGate.deleteChunksByDocuments(docIds) }
      : {}),
    log: deps.log,
  });

  const toolsetDeps: CognitionToolsetDeps = {
    db: deps.db,
    writeGate: deps.writeGate,
    basePorts,
    mirror,
    getNotesMaxBytes: () => deps.getSettings().notesMaxBytes,
    getReconcileSettings: () => ({
      neighborFanout: deps.getSettings().reconcileNeighborFanout,
      deadlineWindowMs: deps.getSettings().reconcileDeadlineWindowMs,
    }),
    getAnnotationSettings: () => ({
      enabled: deps.getSettings().annotations.enabled,
      confidenceCeiling: deps.getSettings().annotationConfidenceCeiling,
      basisCeilings: deps.getSettings().annotationBasisCeilings,
      confidenceFloor: deps.getSettings().annotationConfidenceFloor,
      personProfileBudget: deps.getSettings().personProfileBudget,
    }),
    ...(deps.validateAnnotationEvidence
      ? { validateAnnotationEvidence: deps.validateAnnotationEvidence }
      : {}),
    ...(deps.getEntailmentVerifier ? { getEntailmentVerifier: deps.getEntailmentVerifier } : {}),
    getTaskAutoApply: () => deps.getSettings().tasks.autoApply,
    ...(deps.taskChecks ? { taskChecks: deps.taskChecks } : {}),
    ...(deps.taskPropose ? { taskPropose: deps.taskPropose } : {}),
    ...(deps.interest ? { interest: deps.interest } : {}),
    ...(deps.recordCheck ? { recordCheck: deps.recordCheck } : {}),
    ...(deps.observations ? { createObservationScorer: deps.observations.createScorer } : {}),
    clock,
    log: deps.log,
  };

  // Per-run consumption trackers, keyed on the claimed-run OBJECT the driver
  // passes to both `buildTools` and `promptBuilder` — the WeakMap shares one
  // tracker across the two seams without any lifecycle bookkeeping (a settled
  // run's tracker is garbage-collected with its row object).
  const consumptionByRun = new WeakMap<ClaimedCognitionRun, RunConsumptionTracker>();
  const temporalReviews = new WeakMap<ClaimedCognitionRun, TemporalReview>();
  // Planning samples change as other runs settle. The prompt and the tool
  // limits must describe one attempt, even across asynchronous context reads.
  const recentComparisons = new RecentComparisons();
  const reflectionPlans = new WeakMap<ClaimedCognitionRun, ReturnType<typeof planReflection>>();
  const reflectionReads = new WeakMap<
    ClaimedCognitionRun,
    ReturnType<typeof createKnowledgeSourceReadGuard>
  >();
  function reflectionFor(run: ClaimedCognitionRun) {
    if (run.kind !== "synthesis" || cognitiveWorkflowIdForRun(run.kind, run.payload) !== "noticing")
      return undefined;
    let plan = reflectionPlans.get(run);
    if (!plan) {
      // The planner filters task-linked reactions separately and never selects
      // authored mirrors. Only operator exclusions make all feedback unsafe.
      plan = planReflection(
        deps.db,
        clock(),
        deps.getSettings(),
        tasksEnabled(),
        recentComparisons,
      );
      reflectionPlans.set(run, plan);
    }
    return plan;
  }
  // Background runs never read a document of a source the operator excluded
  // from the Brain, in their prompts' temporal context or through any tool.
  const excludedSources = () => [
    ...deps.getSettings().excludedSources,
    ...(labFeatureEnabled(deps.db, "tasks") ? [] : [OPEN_LOOP_SOURCE_ID]),
  ];
  const sourceFence = createBrainSourceFence(deps.db, excludedSources);
  const tasksEnabled = () => brainTasksAllowed({ sourceFence });
  // Prompts and tool calls must page the same visible records. Keep the
  // interactive toolset on its own port, outside the background exclusions.
  const backgroundTemporalOptions = {
    ...(temporalStoreReads ? { storeReads: temporalStoreReads } : {}),
    getWindowExclusions: excludedSources,
  };
  const temporalQuery = fenceTemporalReader(
    new TemporalQueryService(deps.db, deps.analyticsDb, backgroundTemporalOptions),
    sourceFence,
  );
  const backgroundTemporal = withTaskTemporalPolicy(
    createGatewayTemporalPort(deps.db, deps.analyticsDb, undefined, backgroundTemporalOptions),
    deps.db,
  );
  /** A run whose subject is a document or source excluded from the Brain. */
  const concernsExcludedSource = (run: ClaimedCognitionRun): boolean => {
    if (sourceFence.entries().length === 0) return false;
    const docId =
      (run.kind === "data" ? parseCognitionDataRunPayload(run.payload)?.docId : undefined) ??
      (run.kind === "bootstrap"
        ? parseCognitionBootstrapRunPayload(run.payload)?.docId
        : undefined);
    if (docId !== undefined) return sourceFence.excludedDocuments([docId]).size > 0;
    const daily = run.kind === "daily" ? parseCognitionDailyRunPayload(run.payload) : null;
    return daily !== null && sourceFence.excludesSource(daily.sourceId);
  };
  // The same claim object reaches preflight, prompt construction and tools.
  // Keep one snapshot per attempt. A failed read never means "nothing planned".
  const horizons = new WeakMap<
    ClaimedCognitionRun,
    {
      now: number;
      horizon: Awaited<ReturnType<typeof loadDigestHorizon>>;
      fence: string;
      originalsCurrent: () => boolean;
    }
  >();
  const rankedByRun = new WeakMap<ClaimedCognitionRun, string[]>();
  // A removal can invalidate a cached projection even when exclusions have
  // not changed. Use the same erasure counter as original-read receipts.
  const horizonFence = () => {
    const generation = decisionPayloadErasureGeneration(deps.db);
    if (generation < 0) throw new Error("Calendar visibility unavailable");
    return JSON.stringify([generation, excludedSources()]);
  };
  const captureHorizon = async (run: ClaimedCognitionRun) => {
    const now = clock();
    const fence = horizonFence();
    const horizon = await loadDigestHorizon(temporalQuery, now, localTimeZone());
    if (fence !== horizonFence()) throw new Error("Calendar scope changed during read");
    const originalsCurrent = originalsFor(run).horizon([
      ...new Set(horizon.items.flatMap(documentIdsOf)),
    ]);
    horizons.set(run, { now, horizon, fence, originalsCurrent });
    return horizon;
  };
  const digestDocumentsByRun = new WeakMap<ClaimedCognitionRun, Set<string>>();
  const digestTasksByRun = new WeakMap<ClaimedCognitionRun, MorningTaskLines>();
  const morningReads = new WeakMap<ClaimedCognitionRun, ReturnType<typeof morningOriginals>>();
  function originalsFor(run: ClaimedCognitionRun) {
    let receipts = morningReads.get(run);
    if (!receipts) {
      receipts = morningOriginals(deps.db, horizonFence, sourceFence);
      morningReads.set(run, receipts);
    }
    return receipts;
  }
  const consumptionFor = (run: ClaimedCognitionRun): RunConsumptionTracker => {
    let tracker = consumptionByRun.get(run);
    if (!tracker) {
      tracker = new RunConsumptionTracker();
      consumptionByRun.set(run, tracker);
    }
    return tracker;
  };

  return {
    preflight: async (run, signal) => {
      signal?.throwIfAborted();
      if (isTaskRun(run) && !tasksEnabled()) return "defer";
      // Queued before its source was excluded: settled without a model call.
      if (concernsExcludedSource(run)) return "complete";
      const collision =
        run.kind === "synthesis" ? parseCognitionSynthesisRunPayload(run.payload) : null;
      if (collision?.focus === "annotation-contradiction") {
        const members = liveContradictionMembers(deps.db, collision, excludedSources());
        // Completing a restricted run would remember it as a settled disagreement
        // even if the original becomes eligible again.
        if (!members) {
          const hours = Math.max(1, deps.getSettings().collision.cadenceHours);
          return { deferUntil: clock() + hours * 3_600_000 };
        }
        if (!members.length) return "complete";
      }
      if (collision?.focus === "collision" && collision.temporalAnnotationIds?.length) {
        const now = clock();
        const pair = temporalPair(deps.db, collision, excludedSources(), tasksEnabled(), now);
        if (pair.status === "stale") return "complete";
        if (pair.status === "restricted") {
          const hours = Math.max(1, deps.getSettings().collision.cadenceHours);
          return { deferUntil: now + hours * 3_600_000 };
        }
      }
      const digest = run.kind === "daily" ? parseCognitionDigestRunPayload(run.payload) : null;
      if (!digest) return "continue";
      if (morningBriefSent(deps.db, digest.date)) return "complete";
      // The brief is written into a conversation; with no conversation agent
      // running there is nowhere to send it, so wait without calling a model.
      if (deps.observations) {
        const { sender } = deps.observations;
        const port = sender.getPort();
        if (!port) return "defer";
        await recoverMorningDeliveries(deps.db, port, sender.markSent);
        if (morningBriefSent(deps.db, digest.date)) return "complete";
      }
      let horizon: Awaited<ReturnType<typeof loadDigestHorizon>>;
      try {
        horizon = await captureHorizon(run);
      } catch {
        signal?.throwIfAborted();
        // An unavailable horizon is not an observed empty packet. Retry without inference.
        return "defer";
      }
      signal?.throwIfAborted();
      // The morning recheck decides which observations ship today; the
      // composition only ever sees its ranked list.
      if (deps.observations) {
        const { shipped } = await recheckObservations(
          {
            ...deps.observations.recheck,
            db: deps.db,
            sourceFence,
            clock,
            log: deps.log.child("observations"),
          },
          { runId: run.id, day: digest.date, signal },
        );
        signal?.throwIfAborted();
        rankedByRun.set(
          run,
          shipped.map((item) => item.id),
        );
      }
      return readDigestInputs(
        deps.db,
        clock(),
        deps.getSettings(),
        horizon,
        digest.date,
        tasksEnabled(),
      ).hasInputs
        ? "continue"
        : "complete";
    },
    validateRun: async (run, context) => {
      const collision =
        run.kind === "synthesis" ? parseCognitionSynthesisRunPayload(run.payload) : null;
      if (
        collision?.focus === "annotation-contradiction" &&
        !liveContradictionMembers(deps.db, collision, excludedSources())
      )
        return "The evidence for this comparison is no longer available to the Brain.";
      if (context?.temporalReview) {
        const review = temporalReviews.get(run);
        if (!review) return "Missing time-overlap investigation.";
        return review.validate(
          context.temporalReview.outcome,
          context.temporalReview.observationAttempted,
        );
      }
      const plan = reflectionPlans.get(run);
      if (plan && context?.deliveredPages) {
        // At most three leads. Reuse the same gap, delivery, removal
        // and version checks as an observation based on these originals.
        const guard = reflectionReads.get(run);
        const confirmed = new Set<string>();
        for (const { ids } of plan.leads)
          for (const id of ids) {
            if (context.deliveredPages.has(id) && guard?.routeRevision(id)) confirmed.add(id);
          }
        recentComparisons.complete(plan.leads, confirmed, clock());
      }
      const digest = run.kind === "daily" ? parseCognitionDigestRunPayload(run.payload) : null;
      if (!digest || !deps.observations || morningBriefSent(deps.db, digest.date)) return null;
      const horizon = await loadDigestHorizon(temporalQuery, clock(), localTimeZone());
      return readDigestInputs(
        deps.db,
        clock(),
        deps.getSettings(),
        horizon,
        digest.date,
        tasksEnabled(),
      ).hasInputs
        ? "The morning brief was not sent. Call morning_brief_send exactly once with the complete message."
        : null;
    },
    buildTools: (run, executionContext) => {
      const reflection = reflectionFor(run);
      let incompleteRetrievalBoundary: string | undefined;
      const personProfileReads = new PersonProfileReads(deps.db);
      const runToolsetDeps = {
        personProfileReads,
        ...toolsetDeps,
        sourceFence,
        // A background run loops through many reads in one conversation, so
        // each read is bounded; the run pages a longer body explicitly.
        documentReadChars: deps.getSettings().documentReadChars,
        basePorts: fenceReadPorts(
          {
            ...basePorts,
            temporal: backgroundTemporal,
            // Spend scarce compact slots on citable originals. Apply this
            // before ranking and keep the live source fence around both reads.
            document: reflection?.compact
              ? {
                  ...basePorts.document,
                  supportsKnowledgeAliases: false,
                  fetch: (id, options) =>
                    basePorts.document.fetch(id, { ...options, originalsOnly: true }),
                }
              : basePorts.document,
            search: {
              async search(input, signal) {
                const result = await basePorts.search.search(
                  reflection?.compact ? { ...input, originalsOnly: true } : input,
                  signal,
                );
                const coverage = result.coverage;
                if (
                  coverage?.status !== "scanned" &&
                  coverage?.corpusBoundary &&
                  (!incompleteRetrievalBoundary ||
                    coverage.corpusBoundary > incompleteRetrievalBoundary)
                )
                  incompleteRetrievalBoundary = coverage.corpusBoundary;
                return result;
              },
            },
          },
          sourceFence,
          {
            sqlPortFor: (permittedSourceIds) =>
              ports.createGatewaySqlPort(deps.analyticsDb, { permittedSourceIds }),
            catalogSourceIds: async () =>
              (await deps.analyticsDb.getCatalog()).map((entry) => entry.sourceId),
          },
        ),
      };
      const consumption = consumptionFor(run);
      const parallel = isParallelKnowledgeRun(deps.db, run.id);
      // Searched without the run's coverage wrapper: these reads are the
      // engine's own, not retrieval the model based a completion on.
      const relatedKnowledge = basePorts.search
        ? knowledgeMirrorSearch(deps.db, basePorts.search)
        : undefined;
      const payload =
        run.kind === "synthesis" ? parseCognitionSynthesisRunPayload(run.payload) : null;
      const review =
        payload && createTemporalReview(deps.db, payload, sourceFence, tasksEnabled, clock);
      if (review) temporalReviews.set(run, review);
      const batchId = payload?.focus === "knowledge-maintenance" ? payload.batchId : undefined;
      const guardedBatch = deps.knowledge && batchId;
      const tools = guardedBatch
        ? buildMaintenanceCanonicalTools(
            deps.db,
            deps.writeGate,
            { batchId: guardedBatch, runId: run.id },
            (writeGate) =>
              buildCognitionToolset({ ...runToolsetDeps, writeGate }, run, { consumption }),
            {
              parallel,
              maxVisited: deps.getSettings().knowledge.maxVisitedPerSeed,
              clock,
            },
          )
        : buildCognitionToolset(runToolsetDeps, run, {
            consumption,
            ...(review ? { temporalReview: review } : {}),
          });
      if (guardedBatch && parallel) executionContext?.onParallelReconciliation?.();
      const digest = run.kind === "daily" ? parseCognitionDigestRunPayload(run.payload) : null;
      if (digest && deps.observations)
        tools.push(
          ...withGrantedMutationsOnly(
            [
              buildMorningBriefSendTool(
                {
                  ...deps.observations.sender,
                  rankedObservationIds: rankedByRun.get(run),
                  horizonCurrent: async () => {
                    const snapshot = horizons.get(run);
                    if (!snapshot) return true;
                    try {
                      const current = await loadDigestHorizon(
                        temporalQuery,
                        snapshot.now,
                        localTimeZone(),
                      );
                      return (
                        snapshot.fence === horizonFence() &&
                        JSON.stringify(current) === JSON.stringify(snapshot.horizon)
                      );
                    } catch {
                      return false;
                    }
                  },
                  taskLinesCurrent: () => {
                    const snapshot = digestTasksByRun.get(run);
                    return (
                      !snapshot ||
                      (!sourceFence.excludesSource(OPEN_LOOP_SOURCE_ID) &&
                        morningTaskLinesCurrent(deps.db, snapshot, deps.getSettings()))
                    );
                  },
                  horizonOriginalsCurrent: () => {
                    const snapshot = horizons.get(run);
                    return (
                      !snapshot ||
                      (snapshot.fence === horizonFence() && snapshot.originalsCurrent())
                    );
                  },
                  referencesCurrent: (ids) =>
                    originalsFor(run).current(ids, digestDocumentsByRun.get(run)),
                  db: deps.db,
                  clock,
                  log: deps.log.child("morning-brief"),
                },
                { day: digest.date, runId: run.id },
              ),
            ],
            run,
          ),
        );
      const dependencyReceipts = new KnowledgeDependencyReceipts();
      const maintenance = !!batchId;
      const sourceReads =
        review?.reads ??
        (maintenance || reflection
          ? createKnowledgeSourceReadGuard(deps.db, {
              sourceFence,
              requireObservationReads: !!reflection,
            })
          : undefined);
      if (reflection && sourceReads) reflectionReads.set(run, sourceReads);
      if (deps.knowledge && !reflection) {
        tools.push(
          ...withGrantedMutationsOnly(
            buildKnowledgeTools(deps.knowledge.service, {
              runId: run.id,
              dependencyReceipts,
              routeReadRevision: sourceReads?.routeRevision,
              sourceFence,
              personProfileReads,
              incompleteRetrievalBoundary: () => incompleteRetrievalBoundary,
              checkRecord:
                deps.recordCheck?.forRun(run, { autonomousWithdrawals: true }) ?? undefined,
              parallel,
              scopedOwnersOnly: !isGrantedMutation(
                cognitiveWorkflowIdForRun(run.kind, run.payload),
                "knowledge_save",
              ),
              engine: deps.knowledge.engine,
              markTemporalPresented: (ids, runId) =>
                deps.writeGate.markTemporalAnnotationsRefilePresented(ids, runId),
              ...(relatedKnowledge ? { relatedKnowledge } : {}),
              ...(batchId ? { batchId } : {}),
            }),
            run,
          ),
        );
      }
      if (digest) {
        const index = tools.findIndex((tool) => tool.name === "fetch_many");
        if (index >= 0) tools[index] = originalsFor(run).track(tools[index]!);
      }
      const hinted =
        deps.knowledge && !reflection
          ? withRelatedPageHints(
              deps.db,
              {
                search: relatedKnowledge,
                queueReview: pageReviewQueue(deps.knowledge.service, "related_knowledge_changed"),
                discoveryTargets: maintenance,
                log: deps.log.child("related-knowledge"),
              },
              tools,
            )
          : tools;
      const fenced = fenceExcludedDocumentArguments(
        isolateTaskTools(sourceReads?.wrap(hinted) ?? hinted, tasksEnabled),
        sourceFence,
        existingPageCitations(deps.db, dependencyReceipts),
      );
      if (review) return review.wrap(fenced);
      return reflection
        ? reflectionTools(fenced, reflection.compact, runToolsetDeps.documentReadChars)
        : fenced;
    },
    buildOwnTools: (runId) => [
      ...buildCognitionInteractiveOwnTools(toolsetDeps, runId),
      ...(deps.knowledge ? buildKnowledgeTools(deps.knowledge.service, { runId }) : []),
    ],
    // Read settings live per run so a config change (and the delta-prime caps
    // it carries) takes on the next run, matching getReconcileSettings above.
    promptBuilder: async (run) => {
      const dataPayload = run.kind === "data" ? parseCognitionDataRunPayload(run.payload) : null;
      const datumProjections = dataPayload
        ? (
            await temporalQuery.query({
              from: "1900",
              to: "2300",
              timeZone: "UTC",
              origins: ["projection"],
              documentIds: [dataPayload.docId],
              limit: 100,
            })
          ).items
        : undefined;
      let nearbyTimeline: NearbyTimelineContext | undefined;
      if (dataPayload?.changedAddressedEntryIds !== undefined) {
        const addressed = resolveAddressedEntries(
          deps.db,
          dataPayload.docId,
          dataPayload.changedAddressedEntryIds,
        );
        nearbyTimeline = await loadNearbyTimelineContext(temporalQuery, {
          entries: addressed.entries,
          triggerDocId: dataPayload.docId,
          missingIds: addressed.missingIds,
          entryIdsTruncated: dataPayload.addressedEntriesTruncated,
          metadataUnavailable: addressed.metadataUnavailable,
          now: clock(),
          onError: (entryId, error) => {
            const message = error instanceof Error ? error.message : String(error);
            deps.log.warn(
              `Nearby timeline unavailable for addressed entry ${JSON.stringify(entryId)}: ${JSON.stringify(message)}`,
            );
          },
        });
      }
      // The digest composes editorially and is told not to re-derive the world,
      // so its forward horizon must be resolved here — across BOTH temporal
      // origins, or the brief cannot see a plain calendar event.
      const digest = run.kind === "daily" ? parseCognitionDigestRunPayload(run.payload) : null;
      const isDigest = digest !== null;
      const snapshot = horizons.get(run);
      if (snapshot && rankedByRun.get(run)?.length && snapshot.fence !== horizonFence())
        throw new Error("Observation scope changed after ranking");
      const digestHorizon = isDigest
        ? snapshot && snapshot.fence === horizonFence()
          ? snapshot.horizon
          : await captureHorizon(run)
        : undefined;
      if (isDigest) {
        digestDocumentsByRun.set(
          run,
          new Set(
            (digestHorizon?.items ?? []).flatMap((item) =>
              item.origin === "projection" && item.projection?.documentId
                ? [item.projection.documentId]
                : [],
            ),
          ),
        );
      }
      const presentedRefileIds: string[] = [];
      const cfg = { ...deps.getSettings(), excludedSources: excludedSources() };
      const reflection = reflectionFor(run);
      // The self person's live annotations, gated on the annotation feature
      // (person annotations are part of it). The rendered facts count as
      // consumed on every run, seeded from this same read so the seed matches
      // what the model actually sees.
      const profileDocs = cfg.annotations.enabled
        ? cognitionSeedDocIds(deps.db, run, sourceFence)
        : [];
      const self = resolveSelfMemory(deps.db, cfg.annotations.enabled, undefined, {
        budget: cfg.personProfileBudget,
        excludedSources: cfg.excludedSources,
        now: clock(),
        documentIds: [...profileDocs, ...(digestDocumentsByRun.get(run) ?? [])],
        query: digestHorizon?.items.map((item) => item.label).join(" ") ?? "",
      });
      consumptionFor(run).note("person", [...self.annotationIds]);
      const basePrompt = buildCognitionRunPrompt(run, {
        ...(reflection ? { reflectionPlan: reflection } : {}),
        tasksEnabled: tasksEnabled(),
        maintenanceRulesInSystem: true,
        db: deps.db,
        graphContext: deps.searchPipeline.agentSearchV2Enabled,
        clock,
        cfg,
        // The standing memory, read at claim time.
        memory: { notes: readCognitionNotes(deps.db), selfMemory: self.selfMemory },
        datumProjections,
        nearbyTimeline,
        ...(digestHorizon ? { digestHorizon } : {}),
        onMorningTasks: (snapshot) => digestTasksByRun.set(run, snapshot),
        // Priors the per-kind prompts inline (the synthesis/sweep delta-prime,
        // verification and contradiction batches) count as consumed too.
        onAnnotationsInlined: (store, ids) => consumptionFor(run).note(store, ids),
        onTemporalRefilePresented: (ids) => presentedRefileIds.push(...ids),
        ...(deps.activeDerivationStages
          ? { activeDerivationStages: deps.activeDerivationStages }
          : {}),
      });
      // Stamp the churn casualties this prompt listed with the run's id — the
      // re-file lookup retires them once THIS run completes, and re-presents
      // them if it fails. Stamped before the model sees the prompt so a
      // duplicate presentation cannot race the run's own writes. If the
      // stamp itself rejects, the whole prompt build throws and the attempt
      // fails through the ordinary retry path — the casualties simply stay
      // pending, which is the safe side.
      if (presentedRefileIds.length > 0) {
        await deps.writeGate.markTemporalAnnotationsRefilePresented(presentedRefileIds, run.id);
      }
      if (isDigest && horizons.get(run)?.fence !== horizonFence())
        throw new Error("Calendar scope changed while preparing brief");
      if (digest && !morningSelectionCurrent(deps.db, digest.date, rankedByRun.get(run), clock()))
        throw new Error("Observations changed while preparing brief");
      return basePrompt;
    },
    systemPrompt: async (run) => {
      // The interactive root permits some verified statements without opening
      // originals. Noticing always needs complete originals and verbatim quotes.
      if (run && reflectionFor(run)) {
        return buildNoticingSystemPrompt(deps.getOperatorInstructions?.(), deps.getLocale?.());
      }
      // Trusted rules stay ahead of the changing root reference context.
      // Operator instructions retain their own authority section; derived
      // root prose stays explicitly untrusted even in the system tail.
      const settings = deps.getSettings();
      const annotationsOn = settings.annotations.enabled;
      const rootContext = await runWithPriority("background", () =>
        knowledgeContextReads.knowledgeRootContext(settings.knowledge.rootMaxChars),
      );
      return (
        buildCognitionSystemPrompt({
          tasksEnabled: tasksEnabled(),
          workflowInstructions: buildCognitionWorkflowInstructions(run),
          notesMaxBytes: settings.notesMaxBytes,
          annotationsEnabled: annotationsOn,
          selfPersonId: annotationsOn ? fetchSelfPersonId(deps.db) : null,
          operatorInstructions: deps.getOperatorInstructions?.() ?? "",
          locale: deps.getLocale?.(),
        }) + rootContext
      );
    },
  };
}
