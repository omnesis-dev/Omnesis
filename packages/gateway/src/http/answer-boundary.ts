// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { waitForAnswerSubmission } from "../mcp/answer-wait.js";
import { BadRequestError, ConflictError } from "./errors.js";
import type { PendingAnswerMcpResponse } from "../mcp/answer-server.js";
import type { AnswerService } from "../privacy/answer-service.js";
import type { AnswerProfileReport } from "../privacy/answer-profile.js";
import type { AnswerStage } from "../privacy/answer-stage.js";
import type {
  AnswerEgressEndpoint,
  RecordAnswerEgressInput,
  RecordedAnswerEgress,
} from "../privacy/store-types.js";
import type { CorpusAuthorization } from "../access/corpus-authorization.js";
import type { McpToolInvocationAuditInput } from "../access/types.js";

/** The device token an `/answer` egress is revalidated against; see `RecordAnswerEgressInput`. */
export type DeviceAnswerAuthority = NonNullable<RecordAnswerEgressInput["deviceAnswerAuthority"]>;

/** What the egress commit revalidates and how the released response is shaped for the caller. */
export interface AnswerEgressOptions {
  /** MCP status calls may wait on a hold before recording their single egress. */
  waitSeconds?: number;
  /** Told what a wait is for while it lasts. */
  onStage?: (stage: AnswerStage) => void;
  /** Only clients explicitly declaring receipt support accept a pending result. */
  allowPending?: boolean;
  mcpInvocationAudit?: McpToolInvocationAuditInput;
  deviceAnswerAuthority?: DeviceAnswerAuthority;
  /** The caller declared it accepts citations; see `AnswerResponseShape`. */
  includeCitations?: boolean;
  /**
   * Record the egress through a caller's own boundary instead of the ordinary
   * Answer one. An Answer about a connection's watch firing uses it, so the
   * firing's authority and the task's binding to it are checked again in the
   * same writer transaction that records the answer leaving. Null when the
   * task has not reached a release decision.
   */
  release?: (taskId: string) => Promise<RecordedAnswerEgress | null>;
}

export interface SubmitAnswerBoundaryInput {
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
  approvalMode: "allow" | "never";
  completionRoute?: { integrationDeviceId: string; nativeConversationId: string };
  corpusAuthorization?: CorpusAuthorization;
  /** A watch firing the question is about, with the evidence it may read. */
  subscriptionFiringId?: string;
  evidenceDocumentIds?: readonly string[];
  firingEvidence?: import("../privacy/firing-evidence.js").FiringAnswerEvidence;
  /**
   * Collect a timing profile of the run. Only the MCP `ask_omnesis`
   * `profiling` flag sets this; the REST answer route never does.
   */
  profiling?: boolean;
  /** Told each stage of the turn as it begins. */
  onStage?: (stage: AnswerStage) => void;
}

/**
 * Canonical privacy-release seam shared by REST Answer and MCP Answer.
 * Generation remains durable after disconnect, but egress is recorded only
 * when a live transport is about to receive the released response.
 */
export async function submitAnswerBoundary(
  service: AnswerService,
  ownerId: string,
  input: SubmitAnswerBoundaryInput,
  endpoint: AnswerEgressEndpoint,
  signal?: AbortSignal,
  egress: AnswerEgressOptions = {},
): Promise<RecordedAnswerEgress> {
  // The REST path never profiles: it keeps calling answer() exactly as
  // before, so existing behavior and test doubles are unaffected. Only the
  // MCP profiling variant below goes through answerWithProfile.
  const result = await service.answer({ ownerId, ...input });
  return releaseAnswerBoundary(service, result.taskId, ownerId, endpoint, signal, egress);
}

/**
 * Profiled variant of {@link submitAnswerBoundary} for the MCP Answer
 * `profiling` flag. Returns the recorded egress alongside the timing
 * profile (null when the call did not ask for one).
 */
export async function submitAnswerBoundaryWithProfile(
  service: AnswerService,
  ownerId: string,
  input: SubmitAnswerBoundaryInput,
  endpoint: AnswerEgressEndpoint,
  signal?: AbortSignal,
  egressOptions: AnswerEgressOptions = {},
): Promise<{
  egress: RecordedAnswerEgress | { response: PendingAnswerMcpResponse };
  profile: AnswerProfileReport | null;
}> {
  const { response, profile } =
    egressOptions.allowPending === true
      ? await waitForAnswerSubmission(service, { ownerId, ...input })
      : await service.answerWithProfile({ ownerId, ...input });
  if (response.status === "pending") {
    signal?.throwIfAborted();
    return { egress: { response }, profile: null };
  }
  const egress = await releaseAnswerBoundary(
    service,
    response.taskId,
    ownerId,
    endpoint,
    signal,
    egressOptions,
  );
  return { egress, profile };
}

/** Running-task receipts contain no candidate content and are scoped to their owner. */
export async function getMcpAnswerBoundary(
  service: AnswerService,
  taskId: string,
  ownerId: string,
  signal?: AbortSignal,
  options: AnswerEgressOptions = {},
): Promise<RecordedAnswerEgress | { response: PendingAnswerMcpResponse }> {
  if (options.allowPending !== true)
    return getAnswerBoundary(service, taskId, ownerId, "/mcp", signal, options);
  const response = options.waitSeconds
    ? await service.getResponse(taskId, ownerId, {
        waitSeconds: options.waitSeconds,
        signal,
        waitForGeneration: true,
        onStage: options.onStage,
      })
    : await service.getResponse(taskId, ownerId);
  signal?.throwIfAborted();
  if (!response) {
    const pending = service.getPendingTask(taskId, ownerId);
    if (pending) return { response: pending };
    throw new ConflictError("Answer task has not reached a release decision.");
  }
  return releaseAnswerBoundary(service, taskId, ownerId, "/mcp", signal, options);
}

export async function getAnswerBoundary(
  service: AnswerService,
  taskId: string,
  ownerId: string,
  endpoint: AnswerEgressEndpoint,
  signal?: AbortSignal,
  egress: AnswerEgressOptions = {},
): Promise<RecordedAnswerEgress> {
  const response = egress.waitSeconds
    ? await service.getResponse(taskId, ownerId, {
        waitSeconds: egress.waitSeconds,
        signal,
        onStage: egress.onStage,
      })
    : await service.getResponse(taskId, ownerId);
  if (!response) throw new ConflictError("Answer task has not reached a release decision.");
  return releaseAnswerBoundary(service, taskId, ownerId, endpoint, signal, egress);
}

async function releaseAnswerBoundary(
  service: AnswerService,
  taskId: string,
  ownerId: string,
  endpoint: AnswerEgressEndpoint,
  signal: AbortSignal | undefined,
  options: AnswerEgressOptions,
): Promise<RecordedAnswerEgress> {
  if (signal?.aborted) {
    throw new ConflictError("Answer task completed after the client disconnected.");
  }
  const { allowPending: _allowPending, ...recordOptions } = options;
  const egress = options.release
    ? await options.release(taskId)
    : await service.recordEgress(taskId, ownerId, endpoint, recordOptions);
  if (!egress) throw new ConflictError("Answer task has not reached a release decision.");
  return egress;
}

/**
 * `?citations=true` on an Answer route: the caller accepts `citations` on a
 * released response. Off by default, because clients written before
 * citations existed reject fields they do not know. A query parameter rather
 * than a body field so a newer client can send it to an older gateway, whose
 * strict body schemas would refuse an unknown field.
 */
export function parseAnswerCitationsQuery(value: string | undefined): boolean {
  if (value === undefined || value === "false") return false;
  if (value === "true") return true;
  throw new BadRequestError("citations must be true or false");
}
