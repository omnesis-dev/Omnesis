// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";

import {
  assertNever,
  BACKGROUND_RATE_LIMIT_PATIENCE,
  createLogger,
  formatProviderFailureDetail,
  sanitizeProviderFailureField,
} from "@omnesis/core";
import {
  AgentError,
  MAX_READ_ONLY_ANSWER_CANDIDATE_CHARS,
  type AgentService,
  type AnswerCandidateTrace,
} from "../agent/service.js";
import {
  serializeCorpusAuthorization,
  type CorpusAuthorizationIdentity,
  type CorpusAuthorization,
} from "../access/corpus-authorization.js";
import {
  AnswerStoreError,
  auditDisplay,
  digestCandidate,
  getAnswerTaskResponse,
  loadPrivacyReviewerContext,
} from "./store.js";
import { asksAnew, getTask, getTaskByClientRequest } from "./store-internals.js";
import {
  createAnswerScopeReadObserver,
  assertAnswerRunScopeCurrent,
  assertAnswerTaskScopeCurrent,
  assertAnswerTaskReleaseCurrent,
  type AnswerScopeReadObserver,
} from "./answer-scope.js";
import {
  REDUCTION_RELEASE_LABEL,
  recordedPolicyFamily,
  reviewedPolicyFamily,
  withholdCredentialCitationFields,
} from "./reviewer.js";
import {
  AnswerProfiler,
  runWithAnswerProfiler,
  timeAnswerStoreOp,
  type AnswerProfileReport,
} from "./answer-profile.js";
import type { AnswerHistoryReads } from "./context-reads.js";
import type {
  CompleteAnswerTaskInput,
  AnswerEgressEndpoint,
  AppendAnswerAuditEventInput,
  RecordAnswerEgressInput,
} from "./store-types.js";
import type { McpToolInvocationAuditInput } from "../access/types.js";
import type { ChatMessage } from "@omnesis/agent";
import type { LiveAnswerObserver, LiveAnswerTranscripts } from "./answer-live.js";
import type {
  AnswerCitation,
  AnswerResponse,
  PrivacyCumulativeDisclosure,
  PrivacyExternalMessage,
  PrivacyPolicyDocument,
  PrivacyReviewRecord,
} from "@omnesis/types/privacy";
import type Database from "better-sqlite3";

import type { WriteGate } from "../write-gate.js";
import type { PrivacyPolicyStore } from "./policy-store.js";
import type {
  ApprovedWatchFiringContext,
  PrivacyReviewPolicyFamily,
  PrivacyReviewer,
  PrivacyReviewResult,
} from "./reviewer.js";
import type { FiringAnswerEvidence } from "./firing-evidence.js";
import type { AnswerStage } from "./answer-stage.js";

const log = createLogger("gateway:privacy:answer");

export const DEFAULT_ANSWER_WORKFLOW_TTL_MS = 7 * 24 * 60 * 60 * 1_000;
export const DEFAULT_PRIVACY_APPROVAL_TTL_MS = 24 * 60 * 60 * 1_000;
export const DEFAULT_MAX_CONCURRENT_ANSWERS_PER_OWNER = 2;
export const DEFAULT_MAX_CONCURRENT_ANSWERS_TOTAL = 16;
/**
 * Minimum spacing between escalation push notifications for one caller. A caller
 * that piles up approvals cannot turn the owner's phone into a notification-spam
 * channel: at most one push fires per owner per cooldown. Suppressed approvals
 * still appear in the trusted apps — the first push of a burst already told the
 * user to open Omnesis, where the full pending list is visible.
 */
export const DEFAULT_ESCALATION_COOLDOWN_MS = 60 * 1_000;
export const MAX_ANSWER_CANDIDATE_CHARS = MAX_READ_ONLY_ANSWER_CANDIDATE_CHARS;
export const MAX_RELEASED_HISTORY_CHARS = 200_000;
export const MAX_RELEASED_HISTORY_MESSAGES = 40;

/** What one Answer turn proposes to release: the text and the documents it cites. */
export interface AnswerCandidate {
  answer: string;
  citations: AnswerCitation[];
}

export interface AnswerRequest {
  ownerId: string;
  question: string;
  clientRequestId: string;
  /**
   * The caller's program made `clientRequestId` for this one ask, as `POST /answer`
   * documents, so a repeat is a retry. Leave unset when a model may have chosen it.
   */
  requestIdIsRetryKey?: boolean;
  workflowId?: string;
  conversationId?: string;
  workflowName?: string;
  workflowPurpose?: string;
  approvalMode?: "allow" | "never";
  /** Private immutable document scope for a firing-bound Answer. */
  evidenceDocumentIds?: readonly string[];
  /** Private immutable document or existence-only watch scope. */
  firingEvidence?: FiringAnswerEvidence;
  /** Included in idempotency and persisted audit scope for firing answers. */
  subscriptionFiringId?: string;
  completionRoute?: { integrationDeviceId: string; nativeConversationId: string };
  /** Server-derived external principal corpus boundary. */
  corpusAuthorization?: CorpusAuthorization;
  signal?: AbortSignal;
  /**
   * Collect a timing profile of this run (agent + reviewer LLM calls, tool
   * calls, worker-queue waits, store ops). Served only to the MCP
   * `ask_omnesis` `profiling` flag; every other caller leaves it absent.
   */
  profiling?: boolean;
  /** Durable task receipt for transports that bound their synchronous wait. */
  onTaskStarted?: (taskId: string) => void;
  /** Told each stage of the turn as it begins; must not throw. */
  onStage?: (stage: AnswerStage) => void;
}

export interface AnswerCandidateGenerator {
  generateReadOnlyAnswerCandidate(
    question: string,
    initialHistory: ReadonlyArray<ChatMessage>,
    signal?: AbortSignal,
    onTrace?: (trace: AnswerCandidateTrace) => void,
    options?: {
      evidenceDocumentIds?: readonly string[];
      firingEvidence?: FiringAnswerEvidence;
      corpusAuthorization?: CorpusAuthorization;
      scopeReads?: AnswerScopeReadObserver;
      profiler?: AnswerProfiler;
      onStage?: (stage: AnswerStage) => void;
      live?: LiveAnswerObserver;
    },
  ): ReturnType<AgentService["generateReadOnlyAnswerCandidate"]>;
}

export interface AnswerServiceDeps {
  db: Database.Database;
  scopeHistoryReads?: AnswerHistoryReads;
  writeGate: Pick<
    WriteGate,
    | "beginAnswerTask"
    | "completeAnswerTask"
    | "failAnswerTask"
    | "expirePrivacyApprovals"
    | "appendAnswerAuditEvents"
    | "recordAnswerEgress"
  >;
  agent: AnswerCandidateGenerator;
  reviewer: Pick<PrivacyReviewer, "review">;
  policyStore: Pick<PrivacyPolicyStore, "get" | "runIfRevision"> & {
    readonly path?: string;
    getFamily?: (familyId: string) => Promise<PrivacyPolicyDocument | null>;
    runFamilyIfRevision?: <T>(
      familyId: string,
      expectedRevision: string,
      operation: (document: PrivacyPolicyDocument) => Promise<T>,
    ) => Promise<T | null>;
  };
  notifyApproval?: (approvalId: string) => Promise<void>;
  /**
   * An answer was just held for the owner. Called for every hold, unlike
   * `notifyApproval`, which the phone-push cooldown spaces out.
   */
  onApprovalHeld?: () => void;
  /**
   * An answer's response left for its agent for the first time, which turns a
   * held-then-approved answer from waiting to shared on the owner's surfaces.
   */
  onEgressRecorded?: () => void;
  /** Where a running turn shows itself to the owner. Absent, nothing is shown live. */
  liveTranscripts?: LiveAnswerTranscripts;
  now?: () => number;
  idGen?: (kind: "workflow" | "conversation" | "task" | "approval" | "release") => string;
  workflowTtlMs?: number;
  approvalTtlMs?: number;
  maxConcurrentPerOwner?: number;
  maxConcurrentTotal?: number;
  escalationCooldownMs?: number;
}

export class AnswerTaskInProgressError extends Error {
  constructor(readonly taskId: string) {
    super("The same answer request is already being processed.");
    this.name = "AnswerTaskInProgressError";
  }
}

export class AnswerTaskFailedError extends Error {
  constructor() {
    super("The Answer task failed without releasing an answer.");
    this.name = "AnswerTaskFailedError";
  }
}

export class AnswerCapacityError extends Error {
  constructor() {
    super("Too many answer requests are already running. Try again after one finishes.");
    this.name = "AnswerCapacityError";
  }
}

export class AnswerCandidateLimitError extends Error {
  constructor() {
    super("The generated answer exceeded the privacy review size limit.");
    this.name = "AnswerCandidateLimitError";
  }
}

export class AnswerService {
  private readonly now: () => number;
  private readonly idGen: NonNullable<AnswerServiceDeps["idGen"]>;
  private readonly workflowTtlMs: number;
  private readonly approvalTtlMs: number;
  private readonly maxConcurrentPerOwner: number;
  private readonly maxConcurrentTotal: number;
  private readonly escalationCooldownMs: number;
  private readonly activeByOwner = new Map<string, number>();
  private readonly lastEscalationAt = new Map<string, number>();
  private activeTotal = 0;
  /** The stage each running turn is at, for a caller that waits on its task. */
  private readonly stages = new Map<string, AnswerStage>();
  private readonly scopeObservers = new Map<
    string,
    ReturnType<typeof createAnswerScopeReadObserver>
  >();

  constructor(private readonly deps: AnswerServiceDeps) {
    this.now = deps.now ?? Date.now;
    this.idGen = deps.idGen ?? ((kind) => `${idPrefix(kind)}_${randomUUID()}`);
    this.workflowTtlMs = deps.workflowTtlMs ?? DEFAULT_ANSWER_WORKFLOW_TTL_MS;
    this.approvalTtlMs = deps.approvalTtlMs ?? DEFAULT_PRIVACY_APPROVAL_TTL_MS;
    this.maxConcurrentPerOwner =
      deps.maxConcurrentPerOwner ?? DEFAULT_MAX_CONCURRENT_ANSWERS_PER_OWNER;
    this.maxConcurrentTotal = deps.maxConcurrentTotal ?? DEFAULT_MAX_CONCURRENT_ANSWERS_TOTAL;
    this.escalationCooldownMs = deps.escalationCooldownMs ?? DEFAULT_ESCALATION_COOLDOWN_MS;
  }

  /**
   * Ask, or collect the answer to an ask already running.
   *
   * Capacity is not taken here. It bounds concurrent *agent turns* — the
   * expensive part — and a request only reaches one after the store has told
   * it that the ask is new (see `answerWithinCapacity`). Two consequences the
   * wait contract depends on:
   *
   *   - A repeat of an ask already in flight is a poll. It resolves from the
   *     existing task and consumes no capacity, so a caller waiting the way
   *     the contract tells it to can never lock itself out.
   *   - A request queued behind the writer holds nothing while it waits. What
   *     it is queued for costs the writer, not the model.
   */
  async answer(request: AnswerRequest): Promise<AnswerResponse> {
    return (await this.answerWithProfile(request)).response;
  }

  /**
   * Review a candidate prepared by trusted gateway code through the ordinary
   * Answer policy, reduction and audit path. The producer must already have
   * enforced the request's corpus boundary: review cannot establish which
   * sources contributed uncited prose. This does not record external egress;
   * callers must use recordEgress before returning any released text.
   */
  async answerCandidate(
    request: AnswerRequest,
    candidate: AnswerCandidate,
  ): Promise<AnswerResponse> {
    return (await this.runAnswer(request, structuredClone(candidate))).response;
  }

  /**
   * Answer, plus the timing profile when `request.profiling` is set. The
   * profile covers generation and review; egress recording (which happens
   * afterwards, on the boundary) is not included. Repeat polls of an
   * already-known ask run no turn, so they report a null profile.
   */
  async answerWithProfile(request: AnswerRequest): Promise<{
    response: AnswerResponse;
    profile: AnswerProfileReport | null;
  }> {
    return this.runAnswer(request);
  }

  private async runAnswer(
    request: AnswerRequest,
    candidate?: AnswerCandidate,
  ): Promise<{
    response: AnswerResponse;
    profile: AnswerProfileReport | null;
  }> {
    const profiler = request.profiling ? new AnswerProfiler() : undefined;
    const startedAt = this.now();
    const run = (): Promise<{
      response: AnswerResponse;
      candidateWallMs: number;
      reviewWallMs: number;
      duplicate: boolean;
    }> => this.answerWithinCapacity(request, profiler, candidate);
    const completed = profiler ? await runWithAnswerProfiler(profiler, run) : await run();
    if (!profiler || completed.duplicate) {
      // No profiler, or a repeat poll that ran no turn: nothing to profile.
      return { response: completed.response, profile: null };
    }
    return {
      response: completed.response,
      profile: profiler.buildReport({
        totalWallMs: this.now() - startedAt,
        candidateWallMs: completed.candidateWallMs,
        reviewWallMs: completed.reviewWallMs,
      }).report,
    };
  }

  private async answerWithinCapacity(
    request: AnswerRequest,
    profiler?: AnswerProfiler,
    preparedCandidate?: AnswerCandidate,
  ): Promise<{
    response: AnswerResponse;
    candidateWallMs: number;
    reviewWallMs: number;
    duplicate: boolean;
  }> {
    const startedAt = this.now();
    // Is this ask already known? A repeat is a poll: it resolves from the task
    // that exists and starts no turn, so it must never be refused for capacity
    // — a caller waiting as the contract instructs would be locked out by its
    // own in-flight ask. Only an ask with no task behind it is measured against
    // the turn limit, and only advisorily: this reserves nothing, so waiting
    // for the writer still costs no slot. The binding acquire happens once the
    // store confirms the ask is new; a request that passes here and loses that
    // race fails cleanly rather than hanging.
    const known = getTaskByClientRequest(this.deps.db, request.ownerId, request.clientRequestId);
    if (!known || asksAnew(this.deps.db, known, request))
      this.assertCapacityAvailable(request.ownerId);
    await timeAnswerStoreOp("expirePrivacyApprovals", () =>
      this.deps.writeGate.expirePrivacyApprovals(startedAt),
    );
    const task = await timeAnswerStoreOp("beginAnswerTask", () =>
      this.deps.writeGate.beginAnswerTask({
        ownerId: request.ownerId,
        ...(request.corpusAuthorization?.scopePolicies.length
          ? { scopeAuthorization: serializeCorpusAuthorization(request.corpusAuthorization) }
          : {}),
        workflowId: request.workflowId,
        conversationId: request.conversationId,
        clientRequestId: request.clientRequestId,
        requestIdIsRetryKey: request.requestIdIsRetryKey,
        question: request.question,
        workflowName: request.workflowName,
        workflowPurpose: request.workflowPurpose,
        approvalMode: request.approvalMode,
        subscriptionFiringId: request.subscriptionFiringId,
        completionRoute: request.completionRoute,
        ids: {
          workflowId: this.idGen("workflow"),
          conversationId: this.idGen("conversation"),
          taskId: this.idGen("task"),
        },
        now: startedAt,
        workflowExpiresAt: startedAt + this.workflowTtlMs,
      }),
    );

    request.onTaskStarted?.(task.taskId);
    if (task.duplicate) {
      const existing = getAnswerTaskResponse(this.deps.db, task.taskId, request.ownerId);
      // A repeat poll runs no turn: there is nothing to profile.
      if (existing)
        return { response: existing, candidateWallMs: 0, reviewWallMs: 0, duplicate: true };
      throw new AnswerTaskInProgressError(task.taskId);
    }

    if (request.corpusAuthorization?.scopePolicies.length)
      this.scopeObservers.set(
        task.taskId,
        createAnswerScopeReadObserver(() =>
          assertAnswerRunScopeCurrent(
            this.deps.db,
            task.taskId,
            this.scopeObservers.get(task.taskId)?.snapshot(),
          ),
        ),
      );
    // A candidate prepared elsewhere runs no turn here, so it has nothing to show.
    const live = preparedCandidate ? undefined : this.deps.liveTranscripts?.start(task.taskId);
    let capturedTrace: AnswerCandidateTrace | undefined;
    let tracePersisted = false;
    let capacityHeld = false;
    const enterStage = (stage: AnswerStage): void => {
      this.stages.set(task.taskId, stage);
      request.onStage?.(stage);
    };
    try {
      // The ask is new and the turn is next, so this is the moment the run
      // starts costing something. Acquiring inside the try means a refusal
      // here fails the task through the same path as any other error, rather
      // than leaving a task in `running` that nothing will ever finish.
      this.acquireCapacity(request.ownerId);
      capacityHeld = true;
      const authorization = request.corpusAuthorization;
      if (authorization && authorization.capability !== "answer") {
        throw new Error("Invalid Answer authorization capability.");
      }
      const reviewedAuthorization =
        authorization?.releaseMode === "reviewed" ? authorization : null;
      const unreviewed = authorization?.releaseMode === "unreviewed";
      if (authorization && !reviewedAuthorization && !unreviewed) {
        throw new Error("Answer authorization has no release mode.");
      }
      const candidatePhaseStart = this.now();
      if (
        reviewedAuthorization &&
        (!reviewedAuthorization.policyFamilyId || !reviewedAuthorization.policyRevision)
      ) {
        throw new Error("Reviewed Answer authorization has no policy revision.");
      }
      const [policy, generationContext] = await Promise.all([
        reviewedAuthorization
          ? (this.deps.policyStore.getFamily?.(reviewedAuthorization.policyFamilyId!) ??
            Promise.resolve(null))
          : unreviewed
            ? Promise.resolve(null)
            : this.deps.policyStore.get(),
        Promise.resolve(
          this.loadReviewerContext(
            task.workflowId,
            task.conversationId,
            request.ownerId,
            task.taskId,
            request.signal,
          ),
        ),
      ]);
      if (
        reviewedAuthorization &&
        (!policy || policy.revision !== reviewedAuthorization.policyRevision)
      ) {
        throw new AnswerStoreError(
          "policy_changed",
          "The grant-selected privacy policy is unavailable or changed.",
        );
      }
      const policyFamily = policy ? reviewedPolicyFamily(policy) : undefined;
      if (generationContext.scopeReads)
        this.scopeObservers.get(task.taskId)?.inherit(generationContext.scopeReads);
      const answerHistory = boundReleasedHistory(
        toChatHistory(generationContext.priorExternalConversation),
      );
      // Known bug: #50 — this in-process agent run can hold the event loop
      // long enough to starve trusted-app reads (incl. the approval surface).
      if (!preparedCandidate) enterStage("searching");
      const candidateOptions = {
        onStage: enterStage,
        ...(live ? { live } : {}),
        ...(this.scopeObservers.has(task.taskId)
          ? { scopeReads: this.scopeObservers.get(task.taskId)! }
          : {}),
        ...(request.firingEvidence ? { firingEvidence: request.firingEvidence } : {}),
        ...(request.evidenceDocumentIds
          ? { evidenceDocumentIds: request.evidenceDocumentIds }
          : {}),
        ...(request.corpusAuthorization
          ? { corpusAuthorization: request.corpusAuthorization }
          : {}),
        ...(profiler ? { profiler } : {}),
      };
      assertAnswerRunScopeCurrent(
        this.deps.db,
        task.taskId,
        // Tools and memory have not read anything yet. Their full observer
        // remains incomplete until AgentService constructs the trusted ports.
        generationContext.scopeReads ?? { complete: true, documentIds: [] },
      );
      const candidateResult: AnswerCandidate & { trace?: AnswerCandidateTrace } =
        preparedCandidate ??
        (await this.deps.agent.generateReadOnlyAnswerCandidate(
          request.question,
          answerHistory,
          request.signal,
          (trace) => {
            capturedTrace = trace;
          },
          candidateOptions,
        ));
      assertAnswerRunScopeCurrent(
        this.deps.db,
        task.taskId,
        this.scopeObservers.get(task.taskId)?.snapshot(),
      );
      const candidate: AnswerCandidate = {
        answer: candidateResult.answer,
        citations: withholdCredentialCitationFields(candidateResult.citations),
      };
      capturedTrace ??= candidateResult.trace;
      if (candidate.answer.length > MAX_ANSWER_CANDIDATE_CHARS) {
        throw new AnswerCandidateLimitError();
      }
      await this.persistGenerationAudit(
        task.taskId,
        request.ownerId,
        capturedTrace,
        candidate,
        this.now(),
      );
      tracePersisted = true;
      // The exchange carries the transcript from here on.
      this.deps.liveTranscripts?.finish(task.taskId);
      const candidateWallMs = this.now() - candidatePhaseStart;
      const reviewPhaseStart = this.now();
      if (!unreviewed) enterStage("reviewing");
      const response = unreviewed
        ? await this.releaseUnreviewed(
            task.taskId,
            request.ownerId,
            candidate,
            authorization!.digest,
            task.workflowId,
            task.conversationId,
          )
        : await this.reviewAndCommitFreshDisclosure(
            {
              taskId: task.taskId,
              workflowId: task.workflowId,
              conversationId: task.conversationId,
              ownerId: request.ownerId,
              candidate,
              policy: policy!.policy,
              policyRevision: policy!.revision,
              ...(policyFamily ? { policyFamily } : {}),
              ...(reviewedAuthorization?.policyFamilyId
                ? { policyFamilyId: reviewedAuthorization.policyFamilyId }
                : {}),
              workflowPurpose: task.workflowPurpose,
              currentQuestion: request.question,
              ...approvedWatchFiringOf(request),
              approvalMode: request.approvalMode ?? "allow",
              signal: request.signal,
            },
            profiler,
          );
      assertAnswerTaskScopeCurrent(this.deps.db, task.taskId);
      if (response.status === "approval_required") {
        this.deps.onApprovalHeld?.();
        this.notifyApprovalBestEffort(request.ownerId, response.approvalId);
      }
      return {
        response,
        candidateWallMs,
        reviewWallMs: this.now() - reviewPhaseStart,
        duplicate: false,
      };
    } catch (err) {
      if (capturedTrace && !tracePersisted) {
        try {
          const failure = answerFailureSummary(err);
          await this.persistGenerationAudit(
            task.taskId,
            request.ownerId,
            capturedTrace,
            null,
            this.now(),
            failure,
          );
        } catch (auditErr) {
          log.warn(
            `failed to persist answer trace ${task.taskId}: ${auditErr instanceof Error ? auditErr.message : String(auditErr)}`,
          );
        }
      }
      const summary = answerFailureSummary(err);
      log.warn(
        `answer ${task.taskId} failed: ${summary.code}${summary.detail ? ` (${summary.detail})` : ""}`,
      );
      try {
        await timeAnswerStoreOp("failAnswerTask", () =>
          this.deps.writeGate.failAnswerTask(task.taskId, request.ownerId, this.now(), summary),
        );
      } catch (cleanupErr) {
        log.warn(
          `failed to clean up answer task ${task.taskId}: ${cleanupErr instanceof Error ? cleanupErr.message : String(cleanupErr)}`,
        );
      }
      throw err;
    } finally {
      if (live) this.deps.liveTranscripts?.finish(task.taskId);
      this.scopeObservers.delete(task.taskId);
      this.stages.delete(task.taskId);
      if (capacityHeld) this.releaseCapacity(request.ownerId);
    }
  }

  private async loadReviewerContext(
    workflowId: string,
    conversationId: string,
    ownerId: string,
    taskId: string,
    signal?: AbortSignal,
  ) {
    if (this.scopeObservers.has(taskId) && !this.deps.scopeHistoryReads)
      throw new AgentError(
        "agent_unavailable",
        "Filtered Answer history requires an available read worker.",
      );
    return loadPrivacyReviewerContext(this.deps.db, workflowId, conversationId, ownerId, taskId, {
      reads: this.deps.scopeHistoryReads,
      signal,
    });
  }

  private async completeTask(input: CompleteAnswerTaskInput): Promise<AnswerResponse> {
    const observer = this.scopeObservers.get(input.taskId);
    const response = await this.deps.writeGate.completeAnswerTask({
      ...input,
      ...(observer ? { scopeReads: observer.snapshot() } : {}),
    });
    assertAnswerTaskScopeCurrent(this.deps.db, input.taskId);
    return response;
  }

  assertTaskScopeCurrent(taskId: string, currentIdentity?: CorpusAuthorizationIdentity): void {
    assertAnswerTaskReleaseCurrent(this.deps.db, taskId, currentIdentity);
  }

  /** Only the authenticated task owner can observe an unfinished task receipt. */
  getPendingTask(taskId: string, ownerId: string): { status: "pending"; taskId: string } | null {
    const task = getTask(this.deps.db, taskId);
    if (!task) return null;
    if (task.owner_id !== ownerId)
      throw new AnswerStoreError("owner_mismatch", "Answer task belongs to another caller.");
    return task.status === "running" ? { status: "pending", taskId: task.id } : null;
  }

  async getResponse(
    taskId: string,
    ownerId: string,
    options: {
      waitSeconds?: number;
      signal?: AbortSignal;
      /** Generation waiting is available only to a caller that negotiated pending receipts. */
      waitForGeneration?: boolean;
      /** Told what the wait is for: the running turn's stage, or the owner's decision. */
      onStage?: (stage: AnswerStage) => void;
    } = {},
  ): Promise<AnswerResponse | null> {
    const readResponse = () => {
      // Ownership is checked before observing the stored terminal state.
      const response = getAnswerTaskResponse(this.deps.db, taskId, ownerId);
      const task = response ? null : getTask(this.deps.db, taskId);
      if (task?.owner_id === ownerId && task.status === "failed") {
        throw new AnswerTaskFailedError();
      }
      return response;
    };
    const deadline = performance.now() + (options.waitSeconds ?? 0) * 1_000;
    let reported: AnswerStage | undefined;
    // Pending observations are local reads, not extra caller invocations or egresses.
    // The caller's authority is revalidated by the single final recordEgress commit.
    for (;;) {
      options.signal?.throwIfAborted();
      const response = readResponse();
      const remaining = deadline - performance.now();
      const running =
        options.waitForGeneration === true &&
        response === null &&
        this.getPendingTask(taskId, ownerId) !== null;
      const awaitingApproval =
        response?.status === "approval_required" && response.approvalExpiresAt > this.now();
      if ((!running && !awaitingApproval) || remaining <= 0) break;
      const stage = awaitingApproval ? "awaiting_approval" : this.stages.get(taskId);
      if (stage && stage !== reported) options.onStage?.(stage);
      reported = stage;
      await delay(Math.min(1_000, remaining), undefined, { signal: options.signal });
    }
    options.signal?.throwIfAborted();
    await this.deps.writeGate.expirePrivacyApprovals(this.now());
    options.signal?.throwIfAborted();
    return readResponse();
  }

  async recordEgress(
    taskId: string,
    ownerId: string,
    endpoint: AnswerEgressEndpoint,
    options: {
      mcpInvocationAudit?: McpToolInvocationAuditInput;
      deviceAnswerAuthority?: RecordAnswerEgressInput["deviceAnswerAuthority"];
      includeCitations?: boolean;
    } = {},
  ): Promise<{ response: AnswerResponse; responseJson: string } | null> {
    const { mcpInvocationAudit, deviceAnswerAuthority, includeCitations } = options;
    const recorded = await this.deps.writeGate.recordAnswerEgress({
      id: `egress_${randomUUID()}`,
      taskId,
      ownerId,
      endpoint,
      now: this.now(),
      ...(mcpInvocationAudit ? { mcpInvocationAudit } : {}),
      ...(deviceAnswerAuthority ? { deviceAnswerAuthority } : {}),
      ...(includeCitations ? { includeCitations: true } : {}),
    });
    assertAnswerTaskReleaseCurrent(
      this.deps.db,
      taskId,
      mcpInvocationAudit
        ? {
            principalId: mcpInvocationAudit.principalId,
            grantId: mcpInvocationAudit.grantId,
            grantRevision: mcpInvocationAudit.grantRevision,
            credentialId: mcpInvocationAudit.credentialId,
            accessTokenId: mcpInvocationAudit.accessTokenId,
          }
        : undefined,
    );
    if (recorded?.firstEgress) this.deps.onEgressRecorded?.();
    return recorded;
  }

  private async reviewAndCommitFreshDisclosure(
    input: {
      taskId: string;
      workflowId: string;
      conversationId: string;
      ownerId: string;
      candidate: AnswerCandidate;
      policy: string;
      policyRevision: string;
      /** Named on the review record; absent when the document carries no family. */
      policyFamily?: PrivacyReviewPolicyFamily;
      /** The grant-selected family whose revision fences the release; absent for the default policy. */
      policyFamilyId?: string;
      workflowPurpose: string;
      currentQuestion: string;
      /** What the approved watch's firing this question is about already disclosed. */
      approvedWatchFiring?: ApprovedWatchFiringContext;
      approvalMode: "allow" | "never";
      signal?: AbortSignal;
    },
    profiler?: AnswerProfiler,
    attempt = 0,
  ): Promise<AnswerResponse> {
    const reviewerContext = await this.loadReviewerContext(
      input.workflowId,
      input.conversationId,
      input.ownerId,
      input.taskId,
      input.signal,
    );
    if (reviewerContext.scopeReads)
      this.scopeObservers.get(input.taskId)?.inherit(reviewerContext.scopeReads);
    const reviewHistory = boundReviewerHistory(reviewerContext.priorExternalConversation);
    const cumulativeDisclosure = {
      ...reviewerContext.cumulativeDisclosure,
      olderTurnsOmitted:
        reviewerContext.cumulativeDisclosure.olderTurnsOmitted + reviewHistory.omittedTurns,
    };
    // The review runs inside a task whose answer is already generated, so it
    // waits out a quota reset rather than holding that work for approval.
    assertAnswerRunScopeCurrent(
      this.deps.db,
      input.taskId,
      this.scopeObservers.get(input.taskId)?.snapshot(),
    );
    const review = await this.deps.reviewer.review(
      {
        currentQuestion: input.currentQuestion,
        candidateAnswer: input.candidate.answer,
        candidateCitations: input.candidate.citations,
        policy: input.policy,
        policyRevision: input.policyRevision,
        ...(input.policyFamily ? { policyFamily: input.policyFamily } : {}),
        workflowPurpose: input.workflowPurpose,
        priorExternalConversation: reviewHistory.messages,
        cumulativeDisclosure,
        reviewStage: "initial",
        approvalAvailable: input.approvalMode === "allow",
        ...(input.approvedWatchFiring ? { approvedWatchFiring: input.approvedWatchFiring } : {}),
      },
      input.signal,
      { ...(profiler ? { profiler } : {}), rateLimitPatience: BACKGROUND_RATE_LIMIT_PATIENCE },
    );
    await this.persistReviewAudit(input.taskId, input.ownerId, review, this.now());
    assertAnswerRunScopeCurrent(
      this.deps.db,
      input.taskId,
      this.scopeObservers.get(input.taskId)?.snapshot(),
    );
    try {
      return await this.commitReviewedCandidate(
        input.taskId,
        input.ownerId,
        input.candidate,
        input.policy,
        input.workflowPurpose,
        input.currentQuestion,
        reviewHistory.messages,
        cumulativeDisclosure,
        review,
        input.signal,
        input.approvalMode,
        input.policyFamilyId,
        profiler,
        input.approvedWatchFiring,
        {
          historyWithheld: reviewerContext.scopeHistoryWithheld === true,
          holdOnDisclosureChange: attempt >= MAX_DISCLOSURE_RETRIES,
        },
      );
    } catch (err) {
      if (!(err instanceof AnswerStoreError) || err.code !== "disclosure_changed") throw err;
      return this.reviewAndCommitFreshDisclosure(input, profiler, attempt + 1);
    }
  }

  private async commitReviewedCandidate(
    taskId: string,
    ownerId: string,
    candidate: AnswerCandidate,
    policy: string,
    workflowPurpose: string | undefined,
    currentQuestion: string,
    priorExternalConversation: PrivacyExternalMessage[],
    cumulativeDisclosure: PrivacyCumulativeDisclosure,
    result: PrivacyReviewResult,
    signal?: AbortSignal,
    approvalMode: "allow" | "never" = "allow",
    policyFamilyId?: string,
    profiler?: AnswerProfiler,
    approvedWatchFiring?: ApprovedWatchFiringContext,
    release: ReleaseConditions = { historyWithheld: false, holdOnDisclosureChange: false },
  ): Promise<AnswerResponse> {
    const now = this.now();
    if (result.decision === "allow") {
      return this.releaseAllowed(
        taskId,
        ownerId,
        candidate,
        result.review,
        [],
        false,
        cumulativeDisclosure.revision,
        cumulativeDisclosure.existenceRevision,
        approvalMode,
        policyFamilyId,
        release,
      );
    }
    if (result.decision === "deny") {
      return timeAnswerStoreOp("completeAnswerTask", () =>
        this.completeTask({
          taskId,
          ownerId,
          review: result.review,
          now,
          outcome: { kind: "deny", reason: result.hardStop ? "hard_stop" : "privacy_policy" },
        }),
      );
    }
    if (result.decision === "ask" || result.reducedAnswer === undefined) {
      return this.holdOrDenyWithoutApproval(
        taskId,
        ownerId,
        candidate,
        result.review,
        now,
        false,
        [],
        approvalMode,
      );
    }

    // Every reduction is reviewed before it can leave, and a review may ask for
    // more to be removed. Each round applies what the last review asked for, so
    // the text released or held is always the text its review describes.
    const policyFamily = recordedPolicyFamily(result.review);
    const reductions = new Set<string>();
    let current = candidate;
    let latest = result;
    let combinedReview = result.review;
    let round = 0;
    while (latest.decision === "reduce" && latest.reducedAnswer !== undefined) {
      const reduced: AnswerCandidate = {
        answer: latest.reducedAnswer,
        citations: latest.reducedCitations ?? [],
      };
      const unchanged =
        digestCandidate(reduced.answer, reduced.citations) ===
        digestCandidate(current.answer, current.citations);
      if (round > 0 && (unchanged || round >= MAX_REDUCTION_ROUNDS)) {
        combinedReview = unappliedReductionReview(combinedReview);
        break;
      }
      round += 1;
      current = reduced;
      const roundReductions =
        latest.reductions.length > 0 ? latest.reductions : [REDUCTION_RELEASE_LABEL];
      for (const label of roundReductions) reductions.add(label);
      await this.persistReductionAudit(taskId, ownerId, candidate, reduced, roundReductions);

      // The reduced answer is judged under the policy the first pass named.
      assertAnswerRunScopeCurrent(
        this.deps.db,
        taskId,
        this.scopeObservers.get(taskId)?.snapshot(),
      );
      latest = await this.deps.reviewer.review(
        {
          currentQuestion,
          candidateAnswer: reduced.answer,
          candidateCitations: reduced.citations,
          policy,
          policyRevision: result.review.policyRevision,
          ...(policyFamily ? { policyFamily } : {}),
          workflowPurpose,
          priorExternalConversation,
          cumulativeDisclosure,
          reviewStage: "reduction",
          approvalAvailable: approvalMode === "allow",
          ...(approvedWatchFiring ? { approvedWatchFiring } : {}),
        },
        signal,
        { ...(profiler ? { profiler } : {}), rateLimitPatience: BACKGROUND_RATE_LIMIT_PATIENCE },
      );
      await this.persistReviewAudit(taskId, ownerId, latest, this.now());
      assertAnswerRunScopeCurrent(
        this.deps.db,
        taskId,
        this.scopeObservers.get(taskId)?.snapshot(),
      );
      combinedReview = combineReductionReviews(result.review, combinedReview, latest.review);
    }

    if (latest.decision === "allow") {
      return this.releaseAllowed(
        taskId,
        ownerId,
        current,
        combinedReview,
        [...reductions],
        true,
        cumulativeDisclosure.revision,
        cumulativeDisclosure.existenceRevision,
        approvalMode,
        policyFamilyId,
        release,
      );
    }
    if (latest.decision === "deny") {
      const reason = latest.hardStop ? "hard_stop" : "privacy_policy";
      return timeAnswerStoreOp("completeAnswerTask", () =>
        this.completeTask({
          taskId,
          ownerId,
          review: combinedReview,
          now: this.now(),
          outcome: { kind: "deny", reason },
        }),
      );
    }
    return this.holdOrDenyWithoutApproval(
      taskId,
      ownerId,
      current,
      combinedReview,
      this.now(),
      true,
      [...reductions],
      approvalMode,
    );
  }

  private persistReductionAudit(
    taskId: string,
    ownerId: string,
    original: AnswerCandidate,
    reduced: AnswerCandidate,
    reductions: string[],
  ): Promise<void> {
    const reducedAnswerDigest = digestCandidate(reduced.answer, reduced.citations);
    return timeAnswerStoreOp("appendAnswerAuditEvents", () =>
      this.deps.writeGate.appendAnswerAuditEvents([
        {
          id: `audit_${randomUUID()}`,
          taskId,
          ownerId,
          kind: "reduction_generated",
          display: auditDisplay({
            title: "Reduced candidate",
            status: "reduced",
            text: preview(reduced.answer),
            digest: reducedAnswerDigest,
            reductions,
          }),
          payload: {
            reducedAnswer: reduced.answer,
            reducedCitations: reduced.citations,
            reducedAnswerDigest,
            originalCandidateDigest: digestCandidate(original.answer, original.citations),
            reductions,
          },
          now: this.now(),
        },
      ]),
    );
  }

  private holdForApproval(
    taskId: string,
    ownerId: string,
    candidate: AnswerCandidate,
    review: PrivacyReviewRecord,
    now: number,
    reduced: boolean,
    reductions: string[],
  ): Promise<AnswerResponse> {
    return timeAnswerStoreOp("completeAnswerTask", () =>
      this.completeTask({
        taskId,
        ownerId,
        review,
        now,
        outcome: {
          kind: "approval",
          approvalId: this.idGen("approval"),
          candidateAnswer: candidate.answer,
          candidateCitations: candidate.citations,
          candidateDigest: digestCandidate(candidate.answer, candidate.citations),
          releaseStatus: reduced ? "released_with_reductions" : "released",
          reductions,
          expiresAt: now + this.approvalTtlMs,
        },
      }),
    );
  }

  private holdOrDenyWithoutApproval(
    taskId: string,
    ownerId: string,
    candidate: AnswerCandidate,
    review: PrivacyReviewRecord,
    now: number,
    reduced: boolean,
    reductions: string[],
    approvalMode: "allow" | "never",
  ): Promise<AnswerResponse> {
    if (approvalMode === "allow") {
      return this.holdForApproval(taskId, ownerId, candidate, review, now, reduced, reductions);
    }
    return timeAnswerStoreOp("completeAnswerTask", () =>
      this.completeTask({
        taskId,
        ownerId,
        review,
        now,
        outcome: { kind: "deny", reason: "approval_not_available" },
      }),
    );
  }

  /**
   * Release a candidate whose exact text the reviewer allowed, unless what the
   * reviewer was shown no longer supports an automatic release; then that same
   * text is held.
   */
  private async releaseAllowed(
    taskId: string,
    ownerId: string,
    candidate: AnswerCandidate,
    review: PrivacyReviewRecord,
    reductions: string[],
    reduced: boolean,
    expectedDisclosureRevision: number,
    expectedExistenceDisclosureRevision: number,
    approvalMode: "allow" | "never",
    policyFamilyId: string | undefined,
    conditions: ReleaseConditions,
  ): Promise<AnswerResponse> {
    const hold = (rationale: string) =>
      this.holdOrDenyWithoutApproval(
        taskId,
        ownerId,
        candidate,
        { ...review, fallbackCause: "policy_requires_review", rationale },
        this.now(),
        reduced,
        reductions,
        approvalMode,
      );
    if (conditions.historyWithheld) {
      return hold(
        "Earlier answers in this conversation used sources this agent can no longer read, so this answer could not be checked against everything already shared. Explicit approval is required.",
      );
    }
    // Named families are fenced by runFamilyIfRevision below. The file-backed
    // guard represents only the legacy/default family; applying it to a named
    // family would compare unrelated revision sequences.
    const policyGuard =
      !policyFamilyId && this.deps.policyStore.path
        ? { path: this.deps.policyStore.path, expectedRevision: review.policyRevision }
        : undefined;
    let released: AnswerResponse | null;
    try {
      const operation = () =>
        timeAnswerStoreOp("completeAnswerTask", () =>
          this.completeTask({
            taskId,
            ownerId,
            review,
            now: this.now(),
            outcome: reduced
              ? {
                  kind: "reduce",
                  releaseId: this.idGen("release"),
                  answer: candidate.answer,
                  citations: candidate.citations,
                  reductions,
                  expectedDisclosureRevision,
                  expectedExistenceDisclosureRevision,
                  policyGuard,
                }
              : {
                  kind: "release",
                  releaseId: this.idGen("release"),
                  answer: candidate.answer,
                  citations: candidate.citations,
                  expectedDisclosureRevision,
                  expectedExistenceDisclosureRevision,
                  policyGuard,
                },
          }),
        );
      released = policyFamilyId
        ? ((await this.deps.policyStore.runFamilyIfRevision?.(
            policyFamilyId,
            review.policyRevision,
            operation,
          )) ?? null)
        : await this.deps.policyStore.runIfRevision(review.policyRevision, operation);
    } catch (err) {
      if (!(err instanceof AnswerStoreError)) throw err;
      if (err.code === "disclosure_changed" && conditions.holdOnDisclosureChange) {
        return hold(
          "Workflow disclosures changed repeatedly during review, so explicit approval is required.",
        );
      }
      if (err.code !== "policy_changed") throw err;
      released = null;
    }
    if (released) return released;
    return hold(
      policyFamilyId
        ? "The grant-selected policy changed during review, so explicit approval is required."
        : "The policy changed during review, so explicit approval is required.",
    );
  }

  private async releaseUnreviewed(
    taskId: string,
    ownerId: string,
    candidate: AnswerCandidate,
    scopeDigest: string,
    workflowId: string,
    conversationId: string,
    attempt = 0,
  ): Promise<AnswerResponse> {
    const context = await this.loadReviewerContext(workflowId, conversationId, ownerId, taskId);
    if (context.scopeReads) this.scopeObservers.get(taskId)?.inherit(context.scopeReads);
    const review: PrivacyReviewRecord = {
      recipeVersion: "explicit-unreviewed-v1",
      provider: null,
      model: null,
      confidence: null,
      policyRevision: `unreviewed:${scopeDigest}`,
      findings: [],
      rationale: "The Access Grant explicitly permits release without privacy review.",
    };
    try {
      return await timeAnswerStoreOp("completeAnswerTask", () =>
        this.completeTask({
          taskId,
          ownerId,
          review,
          now: this.now(),
          outcome: {
            kind: "release",
            releaseId: this.idGen("release"),
            answer: candidate.answer,
            citations: candidate.citations,
            expectedDisclosureRevision: context.cumulativeDisclosure.revision,
            expectedExistenceDisclosureRevision: context.cumulativeDisclosure.existenceRevision,
          },
        }),
      );
    } catch (error) {
      if (error instanceof AnswerStoreError && error.code === "disclosure_changed" && attempt < 2) {
        return this.releaseUnreviewed(
          taskId,
          ownerId,
          candidate,
          scopeDigest,
          workflowId,
          conversationId,
          attempt + 1,
        );
      }
      throw error;
    }
  }

  private persistGenerationAudit(
    taskId: string,
    ownerId: string,
    trace: AnswerCandidateTrace | undefined,
    candidate: AnswerCandidate | null,
    now: number,
    failure?: { code: string; message: string },
  ): Promise<void> {
    // Explicit element type: the array is captured by the store-timing
    // closure below, which freezes evolving-array inference.
    const events: AppendAnswerAuditEventInput[] = [];
    if (trace) {
      events.push({
        id: `audit_${randomUUID()}`,
        taskId,
        ownerId,
        kind: "agent_trace" as const,
        display: auditDisplay({
          title: "Agent activity",
          text: "Read-only model and tool activity inside Omnesis.",
          ...(failure ? { detail: failure.message } : {}),
          provider: trace.provider,
          model: trace.model,
        }),
        payload: trace,
        now,
      });
    }
    if (candidate !== null) {
      events.push({
        id: `audit_${randomUUID()}`,
        taskId,
        ownerId,
        kind: "candidate_generated" as const,
        display: auditDisplay({
          title: "Candidate inside Omnesis",
          text: preview(candidate.answer),
          digest: digestCandidate(candidate.answer, candidate.citations),
        }),
        payload: {
          candidateAnswer: candidate.answer,
          candidateCitations: candidate.citations,
          candidateDigest: digestCandidate(candidate.answer, candidate.citations),
        },
        now,
      });
    }
    return timeAnswerStoreOp("appendAnswerAuditEvents", () =>
      this.deps.writeGate.appendAnswerAuditEvents(events),
    );
  }

  private persistReviewAudit(
    taskId: string,
    ownerId: string,
    result: PrivacyReviewResult,
    now: number,
  ): Promise<void> {
    return timeAnswerStoreOp("appendAnswerAuditEvents", () =>
      this.deps.writeGate.appendAnswerAuditEvents([
        {
          id: `audit_${randomUUID()}`,
          taskId,
          ownerId,
          kind: "privacy_review",
          display: auditDisplay({
            title: result.audit.stage === "reduction" ? "Reduction review" : "Privacy review",
            text: result.review.rationale,
            status: result.decision,
            provider: result.review.provider,
            model: result.review.model,
            confidence: result.review.confidence,
            digest: result.audit.envelopeDigest,
            reductions: result.reductions,
          }),
          payload: {
            decision: result.decision,
            hardStop: result.hardStop,
            reductions: result.reductions,
            reducedAnswer: result.reducedAnswer ?? null,
            reducedCitations: result.reducedCitations ?? null,
            review: result.review,
            audit: result.audit,
          },
          now,
        },
      ]),
    );
  }

  /** Refuse early when the turn limit is already reached, reserving nothing. */
  private assertCapacityAvailable(ownerId: string): void {
    const ownerActive = this.activeByOwner.get(ownerId) ?? 0;
    if (ownerActive >= this.maxConcurrentPerOwner || this.activeTotal >= this.maxConcurrentTotal) {
      log.warn(
        `answer capacity refused for owner ${ownerId} before task creation: ${ownerActive}/${this.maxConcurrentPerOwner} owner turns, ${this.activeTotal}/${this.maxConcurrentTotal} total running`,
      );
      throw new AnswerCapacityError();
    }
  }

  private acquireCapacity(ownerId: string): void {
    const ownerActive = this.activeByOwner.get(ownerId) ?? 0;
    if (ownerActive >= this.maxConcurrentPerOwner || this.activeTotal >= this.maxConcurrentTotal) {
      // A refusal is the one Answer outcome a caller cannot diagnose from its
      // own side: it arrives as a bare 503 inside an MCP envelope. Say which
      // limit was hit and what is holding it, so "the gateway refused me" is
      // answerable from the journal alone.
      log.warn(
        `answer capacity refused for owner ${ownerId}: ${ownerActive}/${this.maxConcurrentPerOwner} owner turns, ${this.activeTotal}/${this.maxConcurrentTotal} total running`,
      );
      throw new AnswerCapacityError();
    }
    this.activeByOwner.set(ownerId, ownerActive + 1);
    this.activeTotal += 1;
  }

  private releaseCapacity(ownerId: string): void {
    const ownerActive = this.activeByOwner.get(ownerId) ?? 1;
    if (ownerActive <= 1) this.activeByOwner.delete(ownerId);
    else this.activeByOwner.set(ownerId, ownerActive - 1);
    this.activeTotal = Math.max(0, this.activeTotal - 1);
  }

  private notifyApprovalBestEffort(ownerId: string, approvalId: string): void {
    if (!this.deps.notifyApproval) return;
    if (!this.claimEscalationSlot(ownerId)) {
      log.info(
        `privacy approval ${approvalId} not pushed: owner ${ownerId} was notified within the escalation cooldown (still visible in Omnesis)`,
      );
      return;
    }
    try {
      void this.deps.notifyApproval(approvalId).catch((err) => {
        log.warn(
          `privacy approval notification failed for ${approvalId}: ${err instanceof Error ? err.message : String(err)}`,
        );
      });
    } catch (err) {
      log.warn(
        `privacy approval notification failed for ${approvalId}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  /**
   * Per-owner escalation throttle: returns true (and records the time) at most
   * once per {@link escalationCooldownMs} for a given caller, so a caller cannot
   * flood the owner's devices with pushes. Suppressed approvals are still stored
   * and shown in the trusted apps.
   */
  private claimEscalationSlot(ownerId: string): boolean {
    const now = this.now();
    const last = this.lastEscalationAt.get(ownerId);
    if (last !== undefined && now - last < this.escalationCooldownMs) return false;
    this.lastEscalationAt.set(ownerId, now);
    this.pruneEscalations(now);
    return true;
  }

  private pruneEscalations(now: number): void {
    if (this.lastEscalationAt.size < 256) return;
    for (const [owner, at] of this.lastEscalationAt) {
      if (now - at >= this.escalationCooldownMs) this.lastEscalationAt.delete(owner);
    }
  }
}

/**
 * The operator-facing explanation for a failed answer: an Omnesis-authored
 * sentence, the machine code that produced it, and — when a model provider
 * rejected the request — the provider's own vetted disposition metadata, so a
 * 404 model assignment is distinguishable from a 429 without reading the log.
 */
function answerFailureSummary(err: unknown): {
  code: string;
  message: string;
  detail?: string;
} {
  if (err instanceof AgentError) {
    const detail = formatProviderFailureDetail(err.provider);
    const withDetail = (code: string, message: string) => ({
      // The code is persisted and rendered verbatim beside the provider fields,
      // which are already held to identifier shape. Hold it to the same bar so
      // a producer that ever passes prose through as a code cannot put it on a
      // client's screen.
      code: sanitizeProviderFailureField(code) ?? "answer_generation_or_review_failed",
      message,
      ...(detail ? { detail } : {}),
    });
    switch (err.code) {
      case "http_empty_response":
        return withDetail(
          err.code,
          err.message.includes("finish_reason=length")
            ? "The model returned an empty response (finish_reason=length) before producing a final answer."
            : "The model returned an empty response before producing a final answer.",
        );
      case "http_request_timeout":
        return withDetail(
          err.code,
          "The model did not respond within the request deadline. Try this answer again.",
        );
      case "answer_incomplete":
        return withDetail(
          err.code,
          err.message.includes("max_tokens") || err.message.includes("truncated")
            ? "The model reached its output limit (finish_reason=length) before completing this response."
            : "The model stopped before completing this response.",
        );
      case "answer_canceled":
        return withDetail(err.code, "The request was canceled before Omnesis completed it.");
      case "context_window_exceeded":
        return withDetail(
          err.code,
          "The question and evidence exceeded the selected model's context window.",
        );
      case "answer_empty":
        return withDetail(err.code, "The model completed without producing an answer.");
      case "firing_evidence_unavailable":
        return withDetail(
          err.code,
          "The evidence this watch fired on is no longer in the index, so the question could not be answered from it.",
        );
      case "agent_unconfigured":
        return withDetail(err.code, "No model is assigned to answer external-agent questions.");
      case "http_request_error":
        return withDetail(
          err.code,
          "The model request could not reach the selected model. Check that the backend is running and reachable, then try again.",
        );
      case "http_api_error":
      case "anthropic_api_error":
      case "anthropic_usage_limited":
      case "http_protocol_mismatch":
        // The backend authored this sentence from the HTTP status, or from the
        // account limit it classified, so it already names the condition (bad
        // credentials, missing model, rate limit, a reached usage limit).
        // Forwarding it beats restating it less precisely here.
        return withDetail(err.code, err.message);
      case "http_stream_error":
      case "anthropic_stream_error":
        return withDetail(
          err.code,
          "The model closed the connection before finishing this response.",
        );
      case "rate_limited":
        return withDetail(
          err.code,
          "The model provider rate-limited this request. Try again shortly.",
        );
      default:
        return withDetail(err.code, "Omnesis could not complete this answer.");
    }
  }
  if (err instanceof AnswerCandidateLimitError) {
    return {
      code: "answer_too_large",
      message: "The generated answer exceeded Omnesis's review limit.",
    };
  }
  if (err instanceof AnswerCapacityError) {
    // The turn limit is reached only once the task row exists, so this refusal
    // is recorded like any other terminal condition. Naming it keeps the audit
    // from blaming the model for an answer Omnesis never attempted.
    return {
      code: "answer_capacity",
      message:
        "Omnesis was already running the most answers it allows at once, so this request was refused. Try again after one finishes.",
    };
  }
  if (err instanceof AnswerStoreError && err.code === "policy_changed") {
    return {
      code: "policy_changed",
      message: "The privacy policy changed while this answer was being checked.",
    };
  }
  return {
    code: "answer_generation_or_review_failed",
    message: "Omnesis could not complete this answer.",
  };
}

export function boundReleasedHistory(history: ReadonlyArray<ChatMessage>): ChatMessage[] {
  const kept: ChatMessage[] = [];
  let characters = 0;
  for (let index = history.length - 1; index >= 0; index -= 2) {
    const pairStart = Math.max(0, index - 1);
    const pair = history.slice(pairStart, index + 1);
    const pairCharacters = pair.reduce(
      (total, message) =>
        total +
        message.parts.reduce(
          (partTotal, part) => partTotal + (part.kind === "text" ? part.text.length : 0),
          0,
        ),
      0,
    );
    if (
      kept.length + pair.length > MAX_RELEASED_HISTORY_MESSAGES ||
      characters + pairCharacters > MAX_RELEASED_HISTORY_CHARS
    ) {
      break;
    }
    kept.unshift(...pair);
    characters += pairCharacters;
  }
  return kept;
}

function combineReductionReviews(
  first: PrivacyReviewRecord,
  previous: PrivacyReviewRecord,
  latest: PrivacyReviewRecord,
): PrivacyReviewRecord {
  return {
    ...latest,
    recipeVersion: `${first.recipeVersion}+reduction-check`,
    confidence:
      previous.confidence === null || latest.confidence === null
        ? null
        : Math.min(previous.confidence, latest.confidence),
    // Only the latest findings describe the reduced answer that is actually
    // released or held. Earlier passes classified text at a higher detail, so
    // merging their findings here would let a standing grant, minted from this
    // record, cover more detail than the user approved. They remain in their
    // own audit events.
    findings: latest.findings,
    rationale: `Reduction requested. Review of the reduced answer: ${latest.rationale}`,
  };
}

/**
 * The record for a reduced answer held because its last review asked for a
 * further change that was not made. The review's own words may describe that
 * change as done, so the record says first that the held text lacks it.
 */
function unappliedReductionReview(review: PrivacyReviewRecord): PrivacyReviewRecord {
  return {
    ...review,
    fallbackCause: review.fallbackCause ?? "policy_requires_review",
    rationale: `The reviewer asked for a further reduction that was not applied, so this answer may still contain the detail it describes. ${review.rationale}`,
  };
}

/** What, besides the reviewer's verdict, decides whether an allowed answer is released or held. */
interface ReleaseConditions {
  /** Earlier turns were kept from the reviewer because this caller may no longer read their sources. */
  historyWithheld: boolean;
  /** Hold instead of reviewing again when another release changed what the workflow has disclosed. */
  holdOnDisclosureChange: boolean;
}

/** Reviews repeated because another release changed the workflow's disclosures, before holding. */
const MAX_DISCLOSURE_RETRIES = 2;

/**
 * Reductions applied to one answer before it is held for the user instead. A
 * reviewer may find one kind of detail per round, such as an address, then the
 * links, then an amount, so the limit is above what a careful policy names.
 */
const MAX_REDUCTION_ROUNDS = 6;

const MAX_REVIEW_HISTORY_CHARS = 80_000;
const MAX_REVIEW_HISTORY_MESSAGES = 20;

function boundReviewerHistory(history: ReadonlyArray<PrivacyExternalMessage>): {
  messages: PrivacyExternalMessage[];
  omittedTurns: number;
} {
  const kept: PrivacyExternalMessage[] = [];
  let characters = 0;
  for (let index = history.length - 1; index >= 0; index -= 2) {
    const pair = history.slice(Math.max(0, index - 1), index + 1);
    const pairCharacters = pair.reduce(
      (total, message) =>
        total +
        message.content.length +
        (message.citations ? JSON.stringify(message.citations).length : 0),
      0,
    );
    if (
      kept.length + pair.length > MAX_REVIEW_HISTORY_MESSAGES ||
      characters + pairCharacters > MAX_REVIEW_HISTORY_CHARS
    ) {
      break;
    }
    kept.unshift(...pair);
    characters += pairCharacters;
  }
  return { messages: kept, omittedTurns: Math.max(0, (history.length - kept.length) / 2) };
}

function toChatHistory(history: ReadonlyArray<PrivacyExternalMessage>): ChatMessage[] {
  return history.map((message) => ({
    role: message.role,
    parts: [{ kind: "text", text: message.content }],
  }));
}

function preview(value: string): string {
  return value.length <= 4_000 ? value : `${value.slice(0, 4_000)}\n...`;
}

function idPrefix(kind: Parameters<NonNullable<AnswerServiceDeps["idGen"]>>[0]): string {
  switch (kind) {
    case "workflow":
      return "wf";
    case "conversation":
      return "conv";
    case "task":
      return "task";
    case "approval":
      return "approval";
    case "release":
      return "release";
    default:
      return assertNever(kind);
  }
}

/**
 * What an approved watch's firing already told the agent asking about it, for
 * the privacy reviewer. A request carries a firing only once the firing's
 * authority admitted it: the asker is the agent that keeps the watch, and the
 * watch fired because the user approved it. Nothing for any other request.
 */
export function approvedWatchFiringOf(
  request: Pick<AnswerRequest, "subscriptionFiringId" | "evidenceDocumentIds" | "firingEvidence">,
): { approvedWatchFiring?: ApprovedWatchFiringContext } {
  if (!request.subscriptionFiringId) return {};
  const documentIds =
    request.firingEvidence?.kind === "documents"
      ? request.firingEvidence.documentIds
      : request.evidenceDocumentIds;
  if (documentIds && documentIds.length > 0) {
    return { approvedWatchFiring: { evidence: "documents", documentIds: [...documentIds] } };
  }
  return request.firingEvidence ? { approvedWatchFiring: { evidence: "condition" } } : {};
}
