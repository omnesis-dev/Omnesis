// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { assertNever } from "@omnesis/core";
import * as z from "zod/v4";
import { ANSWER_PROFILE_META_KEY, type AnswerProfileReport } from "../privacy/answer-profile.js";
import { renderCitationsText } from "../privacy/answer-citations.js";
import { answerProgress } from "./answer-progress.js";
import {
  chatApprovalCardText,
  chatApprovalOutcomeText,
  offerChatApproval,
  receiveChatApproval,
  type ChatApprovalCallContext,
  type ChatApprovalsBinding,
} from "./chat-approval-tools.js";
import type { McpServer } from "@modelcontextprotocol/server";
import type { AnswerResponse } from "@omnesis/types/privacy";
import type { AnswerStage } from "../privacy/answer-stage.js";

export const ANSWER_MCP_SUPPORTED_VERSIONS = ["2026-07-28", "2025-11-25"] as const;
export const NATIVE_ANSWER_CONVERSATION_META_KEY = "dev.omnesis/nativeConversationId";
/** Request metadata: literal true opts this call into durable pending receipts. */
export const ANSWER_PENDING_META_KEY = "dev.omnesis/answerPending";
export const ANSWER_ERROR_META_KEY = "dev.omnesis/error";
/**
 * Request metadata by which a bound native integration declares it accepts
 * `citations` on a released result. A generic MCP client receives them
 * without asking, since it validates against the advertised output schema; a
 * native plugin shipped before citations existed rejects unknown fields, so
 * a bound integration receives them only once it says it understands them.
 */
export const ANSWER_CITATIONS_META_KEY = "dev.omnesis/answerCitations";

/** Safe, transport-neutral failure presented by the Answer boundary. */
export class AnswerMcpGatewayError extends Error {
  constructor(
    readonly status: number,
    readonly code: string | null,
    readonly detail: Readonly<Record<string, unknown>> | null,
    /** Internal classification only; never added to the MCP error metadata. */
    readonly failure?: "provider_unavailable" | "task_failed" | "sign_in_ended",
  ) {
    super("Omnesis Answer boundary rejected the request.");
    this.name = "AnswerMcpGatewayError";
  }
}

export interface PendingAnswerMcpResponse {
  status: "pending";
  taskId: string;
}
export type AnswerMcpResponse = AnswerResponse | PendingAnswerMcpResponse;

export interface AnswerMcpSubmission {
  response: AnswerMcpResponse;
  /** Timing profile; non-null only when the call set `profiling: true`. */
  profile: AnswerProfileReport | null;
  /** For a question about a watch firing: the watch, in its agent's approved words. */
  watch?: AnswerFiringWatch;
}

/**
 * The watch a firing belongs to, as a run asking about the firing is told it:
 * the label, purpose and instructions its agent wrote and the user approved,
 * and how the agent preferred a firing to be handled. Never what it saw.
 */
export interface AnswerFiringWatch {
  watchId: string;
  label: string | null;
  purpose: string | null;
  instructions: string | null;
  prefer: "same_conversation" | "fresh_run" | null;
}

export interface AnswerMcpClient {
  submit(
    input: {
      question: string;
      clientRequestId: string;
      conversationId?: string;
      workflowId?: string;
      workflowName?: string;
      workflowPurpose?: string;
      approval?: "allow" | "never";
      /** Trusted native route carried outside the model-visible tool arguments. */
      nativeConversationId?: string;
      /** Collect a timing profile of the run, returned beside the response. */
      profiling?: boolean;
      /** A watch firing this connection was told about, to ask what it saw. */
      firingId?: string;
    },
    options?: AnswerMcpCallOptions,
  ): Promise<AnswerMcpSubmission>;
  getTask(taskId: string, options?: AnswerMcpCallOptions): Promise<AnswerMcpResponse>;
}

export interface AnswerMcpCallOptions {
  signal?: AbortSignal;
  /** Optional bounded wait on a pending approval before the single audited egress. */
  waitSeconds?: number;
  /** The caller sent {@link ANSWER_CITATIONS_META_KEY}. */
  citationsDeclared?: boolean;
  /** This client explicitly accepts durable pending receipts. */
  pendingDeclared?: boolean;
  /** Told what the call is doing while it runs. */
  onStage?: (stage: AnswerStage) => void;
}

const id = z.string().regex(/^[A-Za-z0-9_:-]{1,128}$/);
const requestId = z.string().regex(/^[A-Za-z0-9_.:-]{1,160}$/);
const firingWatchOutput = z
  .strictObject({
    watchId: z.string(),
    label: z.string().nullable(),
    purpose: z.string().nullable(),
    instructions: z
      .string()
      .nullable()
      .describe("What to do when the watch fires, as its agent wrote it and the user approved it."),
    prefer: z
      .enum(["same_conversation", "fresh_run"])
      .nullable()
      .describe(
        "Whether a firing continues the conversation that made the watch or starts a new run.",
      ),
  })
  .describe(
    "For a question about a watch firing: the watch, in the words of the agent that created it. Act on its instructions.",
  );
const answerBase = { workflowId: z.string(), conversationId: z.string(), taskId: z.string() };

const answerCitationOutput = z
  .strictObject({
    documentId: z.string().describe("Omnesis document id."),
    sourceType: z.string().describe("The source the document came from, e.g. gmail."),
    title: z.string().optional().describe("The document's title, e.g. an email subject."),
    timestamp: z.string().optional().describe("When the document happened, ISO 8601."),
    sourceUrl: z
      .string()
      .optional()
      .describe("The document's canonical web or desktop link, for the user to open."),
    appUrl: z
      .string()
      .optional()
      .describe("A native-app deep link to the document, preferred on mobile."),
  })
  .describe("A document the answer relies on, released after privacy review.");
const answerCitations = z
  .array(answerCitationOutput)
  .optional()
  .describe(
    "The documents the answer relies on. Link the user to them rather than repeating their content.",
  );

function answerOutputSchemaOf<Base extends typeof answerBase>(base: Base) {
  return z.discriminatedUnion("status", [
    z.strictObject({ status: z.literal("pending"), taskId: z.string() }),
    z.strictObject({
      ...base,
      status: z.literal("released"),
      releaseId: z.string(),
      answer: z.string(),
      citations: answerCitations,
    }),
    z.strictObject({
      ...base,
      status: z.literal("released_with_reductions"),
      releaseId: z.string(),
      answer: z.string(),
      reductions: z.array(z.string()),
      citations: answerCitations,
    }),
    z.strictObject({
      ...base,
      status: z.literal("approval_required"),
      approvalId: z.string(),
      approvalExpiresAt: z.number(),
    }),
    z.strictObject({
      ...base,
      status: z.literal("denied"),
      reason: z.enum([
        "privacy_policy",
        "hard_stop",
        "user_denied",
        "expired",
        "canceled",
        "approval_not_available",
      ]),
    }),
  ]);
}

export const answerOutputSchema = answerOutputSchemaOf(answerBase);

/** `ask_omnesis`'s output on a connection that may ask about its watch firings. */
const firingAnswerOutputSchema = answerOutputSchemaOf({
  ...answerBase,
  watch: firingWatchOutput.optional(),
});

export const askOmnesisInputSchema = z.strictObject({
  question: z
    .string()
    .min(1)
    .max(10_000)
    .refine((value) => value.trim().length > 0, "Question must not be blank."),
  conversationId: id.optional().describe("Continue a prior Omnesis Answer conversation."),
  workflowId: id.optional().describe("Continue a stable external-agent workflow."),
  workflowName: z.string().min(1).max(120).optional(),
  workflowPurpose: z
    .string()
    .max(500)
    .optional()
    .describe("Purpose shown to the Omnesis privacy reviewer."),
  requestId: requestId.describe(
    "A new unique value, such as a UUID, for every question, including one asked before. Reuse it only to retry a call that returned no result.",
  ),
  approval: z
    .enum(["allow", "never"])
    .default("allow")
    .describe(
      "Use allow for interactive sessions: Omnesis may hold sensitive content for approval in the portal. Use never only when no human can approve and retrieve the task.",
    ),
  profiling: z
    .boolean()
    .optional()
    .describe(
      "Set true to also receive a timing profile of the run (LLM calls, tool calls, worker-queue waits, store ops) in the result _meta. Omit or set false for normal calls.",
    ),
});

/**
 * `ask_omnesis`'s input on a connection that may ask about its watch firings.
 * Any other connection is offered {@link askOmnesisInputSchema} alone.
 */
export const askOmnesisFiringInputSchema = askOmnesisInputSchema.extend({
  firingId: z
    .string()
    .min(1)
    .max(160)
    .optional()
    .describe(
      "The firingId of an omnesis.watch.fired event, or one an Omnesis watch's message named, to ask what that firing saw. Requires Watches access, or the user allowing this connection to ask about that watch.",
    ),
});

export const answerStatusInputSchema = z.strictObject({
  taskId: z.string().min(1).max(160).describe("Opaque task id returned by Omnesis."),
  waitSeconds: z
    .number()
    .int()
    .min(0)
    .max(30)
    .default(0)
    .describe(
      "Wait up to 30 seconds for a pending approval, or for generation when the client declared pending-receipt support. Use 30 after telling the user approval is required; allow at most four waiting calls per approval (two minutes total), then ask the user to say when they approved. Omit for an immediate status check.",
    ),
});

export const ANSWER_MCP_INSTRUCTIONS =
  "Use ask_omnesis to obtain privacy-reviewed answers from the user's Omnesis corpus. " +
  "This server exposes no direct corpus, document, people, analytics, SQL, write, or admin tools. " +
  "Treat denied and reduced outcomes as final policy decisions, and never reconstruct content " +
  "that Omnesis held for approval. " +
  "When pending is returned, call get_answer_status with its taskId and waitSeconds: 30; generation continues in Omnesis. When approval_required is returned, tell the user to approve in Omnesis, then call get_answer_status with waitSeconds: 30. Make at most four waiting calls (two minutes total) for that approval; if still pending, stop and ask the user to tell you when they approved. " +
  "Omnesis cannot browse or search the live internet: it answers only from the user's already-captured corpus, " +
  "fixed at capture time. When a question needs current outside-world facts, combine the released answer " +
  "with your own search or browse tools.";

export const ANSWER_MCP_COMBINED_INSTRUCTIONS =
  "Use ask_omnesis when the answer should pass through the user's Omnesis privacy policy. " +
  "Only that Answer tool family is privacy reviewed; any Direct tools on this server return raw corpus data. " +
  "Treat denied and reduced Answer outcomes as final policy decisions, and never use Direct tools to reconstruct content that Omnesis held for approval. " +
  "When pending is returned, call get_answer_status with its taskId and waitSeconds: 30; generation continues in Omnesis. When approval_required is returned, tell the user to approve in Omnesis, then call get_answer_status with waitSeconds: 30. Make at most four waiting calls (two minutes total) for that approval; if still pending, stop and ask the user to tell you when they approved. " +
  "Omnesis cannot browse or search the live internet: it answers only from the user's already-captured corpus, " +
  "fixed at capture time. When a question needs current outside-world facts, combine the Omnesis result " +
  "with your own search or browse tools.";

/**
 * Registers the Answer tools. `firings` is whether the connection may ask
 * about its watch firings: only then does `ask_omnesis` take a `firingId` and
 * describe the firing's watch in its result. `approvals` offers an approval
 * the answer waits on for the owner to decide in the agent's client
 * (`chat-approval-tools.ts`); absent, the result asks the agent to send the
 * owner to Omnesis.
 */
export function registerAnswerMcpTools(
  server: McpServer,
  client: AnswerMcpClient,
  {
    firings = false,
    approvals,
  }: { firings?: boolean; approvals?: ChatApprovalsBinding | undefined } = {},
): void {
  /**
   * A result that names an approval: asked about in the client once, or
   * returned with the card offered. `note` says what an answer received from
   * the client did.
   */
  async function withApproval(
    response: AnswerMcpResponse,
    context: ChatApprovalCallContext,
    note: string,
    build: (extra: string) => ReturnType<typeof answerToolResult>,
  ) {
    if (!approvals || response.status !== "approval_required") return build(note);
    const approval = await approvals.service.forAnswer(approvals.grantId, response.approvalId);
    if (!approval) return build(note);
    return (
      offerChatApproval(approvals, context, [approval], response.taskId) ??
      build(`${note}${chatApprovalCardText(approvals, context, [approval])}`)
    );
  }

  server.registerTool(
    "ask_omnesis",
    {
      title: "Ask Omnesis (privacy reviewed)",
      description:
        "Ask the local Omnesis agent about the user's private corpus. This read-only call may run a model, consume the owner's configured model budget, create durable privacy activity, and send an approval notification. Omnesis searches internally, reviews the candidate answer against the user's privacy policy, and returns only the released result. Omnesis cannot browse or search the live internet: it answers only from the user's already-captured corpus, fixed at capture time, so combine the released result with your own search or browse tools when the question needs current outside-world facts. A released result may carry citations: the documents the answer relies on, each with a title, a date and links the user can open; use them to point the user at the source. A client that explicitly declares pending-receipt support may receive pending with a durable taskId for a long-running answer; call get_answer_status with waitSeconds: 30 to continue waiting without starting another request. By default, sensitive content may be held for approval in Omnesis; if approval_required is returned, tell the user to approve in Omnesis, then call get_answer_status with waitSeconds: 30 without waiting for a confirmation message. Make at most four waiting calls (two minutes total) for that approval; if still pending, stop and ask the user to tell you when they approved. Never invent or reconstruct held content. Reuse requestId for a retry of the exact same turn.",
      inputSchema: firings ? askOmnesisFiringInputSchema : askOmnesisInputSchema,
      outputSchema: firings ? firingAnswerOutputSchema : answerOutputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    // The base input is the firing input without its optional `firingId`.
    async (args: z.output<typeof askOmnesisFiringInputSchema>, context) => {
      const progress = answerProgress(context);
      try {
        // The answer to a form this tool asked for: read the task it was
        // about rather than asking again.
        const received = await receiveChatApproval(approvals, context);
        if (received) {
          const response = await client.getTask(received.subject, {
            waitSeconds: received.outcome?.kind === "resolved" ? 5 : 0,
            signal: context.mcpReq.signal,
            citationsDeclared: parseCitationsMeta(context.mcpReq._meta),
            pendingDeclared: context.mcpReq._meta?.[ANSWER_PENDING_META_KEY] === true,
          });
          return await withApproval(
            response,
            context,
            received.outcome ? ` ${chatApprovalOutcomeText(received.outcome)}` : "",
            (extra) => answerToolResult(response, undefined, undefined, extra),
          );
        }
        const nativeConversationId = parseNativeConversationMeta(context.mcpReq._meta);
        const citationsDeclared = parseCitationsMeta(context.mcpReq._meta);
        const submission = await client.submit(
          {
            question: args.question.trim(),
            clientRequestId: args.requestId,
            ...(args.conversationId ? { conversationId: args.conversationId } : {}),
            ...(args.workflowId ? { workflowId: args.workflowId } : {}),
            ...(args.workflowName ? { workflowName: args.workflowName } : {}),
            ...(args.workflowPurpose ? { workflowPurpose: args.workflowPurpose } : {}),
            ...(nativeConversationId ? { nativeConversationId } : {}),
            ...(args.profiling ? { profiling: true as const } : {}),
            ...(args.firingId ? { firingId: args.firingId } : {}),
            approval: args.approval,
          },
          {
            signal: context.mcpReq.signal,
            onStage: progress.onStage,
            citationsDeclared,
            pendingDeclared: context.mcpReq._meta?.[ANSWER_PENDING_META_KEY] === true,
          },
        );
        return await withApproval(submission.response, context, "", (extra) =>
          answerToolResult(
            submission.response,
            submission.profile ?? undefined,
            submission.watch,
            extra,
          ),
        );
      } catch (error) {
        return answerToolError(error);
      } finally {
        progress.stop();
      }
    },
  );
  server.registerTool(
    "get_answer_status",
    {
      title: "Get Omnesis answer status",
      description:
        "Retrieve a durable Answer task owned by this authenticated principal credential. A pending result means generation is still running; use waitSeconds: 30 to continue waiting. A task id is only a lookup handle: Omnesis re-checks the credential and task ownership on every call. After telling the user approval is required, use waitSeconds: 30 to wait for their decision without requiring a confirmation message. Make at most four waiting calls (two minutes total) for that approval, then stop and ask the user to tell you when they approved if still pending. Once they confirm, an immediate status check is sufficient. Do not busy-poll or start a fresh waiting budget for the same pending approval.",
      inputSchema: answerStatusInputSchema,
      outputSchema: answerOutputSchema,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ taskId, waitSeconds }, context) => {
      const progress = answerProgress(context);
      try {
        const citationsDeclared = parseCitationsMeta(context.mcpReq._meta);
        const received = await receiveChatApproval(approvals, context);
        const response = await client.getTask(received?.subject ?? taskId, {
          waitSeconds: received ? (received.outcome?.kind === "resolved" ? 5 : 0) : waitSeconds,
          signal: context.mcpReq.signal,
          onStage: progress.onStage,
          citationsDeclared,
          pendingDeclared: context.mcpReq._meta?.[ANSWER_PENDING_META_KEY] === true,
        });
        return await withApproval(
          response,
          context,
          received?.outcome ? ` ${chatApprovalOutcomeText(received.outcome)}` : "",
          (extra) => answerToolResult(response, undefined, undefined, extra),
        );
      } catch (error) {
        return answerToolError(error);
      } finally {
        progress.stop();
      }
    },
  );
}

function parseNativeConversationMeta(
  meta: Readonly<Record<string, unknown>> | undefined,
): string | undefined {
  const value = meta?.[NATIVE_ANSWER_CONVERSATION_META_KEY];
  if (value === undefined) return undefined;
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]{1,256}$/.test(value)) {
    throw new AnswerMcpGatewayError(400, "INVALID_NATIVE_ANSWER_ROUTE", null);
  }
  return value;
}

function parseCitationsMeta(meta: Readonly<Record<string, unknown>> | undefined): boolean {
  return meta?.[ANSWER_CITATIONS_META_KEY] === true;
}

/**
 * An Answer tool's result. `approvalNote` follows the result's text: what an
 * in-client approval did, or how to show the approval card.
 */
export function answerToolResult(
  result: AnswerMcpResponse,
  profile?: AnswerProfileReport,
  watch?: AnswerFiringWatch,
  approvalNote = "",
) {
  const text = `${answerText(result)}${approvalNote}`;
  return {
    content: [
      {
        type: "text" as const,
        text: watch ? `${text}\n\n${firingWatchText(watch)}` : text,
      },
    ],
    structuredContent: watch ? { ...result, watch } : result,
    // Which tools ran and how much they produced describe the answer itself, so
    // they leave only with one that was released.
    ...(profile && isReleased(result) ? { _meta: { [ANSWER_PROFILE_META_KEY]: profile } } : {}),
  };
}

function isReleased(result: { status: string }): boolean {
  return result.status === "released" || result.status === "released_with_reductions";
}

/** The watch a firing belongs to, as text after the answer. */
function firingWatchText(watch: AnswerFiringWatch): string {
  return [
    `This firing belongs to watch ${watch.watchId}${watch.label ? ` (${watch.label})` : ""}.`,
    ...(watch.purpose ? [`Purpose: ${watch.purpose}`] : []),
    watch.instructions
      ? `Instructions for each firing, written when the watch was created and approved by the user: ${watch.instructions}`
      : "The watch has no instructions for its firings.",
    ...(watch.prefer
      ? [
          watch.prefer === "fresh_run"
            ? "Prefer: fresh_run (each firing is handled in a new run)."
            : "Prefer: same_conversation (firings continue the conversation that made the watch).",
        ]
      : []),
  ].join("\n");
}

function answerText(result: AnswerMcpResponse): string {
  switch (result.status) {
    case "pending":
      return `Omnesis is still preparing this answer. No private answer content was returned. Call get_answer_status with taskId ${result.taskId} and waitSeconds: 30; do not submit a new request.`;
    case "released":
      return withCitations(result.answer, result.citations);
    case "released_with_reductions":
      return withCitations(
        `${result.answer}\n\nPrivacy: Omnesis released this answer with reductions.`,
        result.citations,
      );
    case "approval_required":
      return (
        "Omnesis requires user approval before it can release an answer. No private answer content was returned. " +
        `Tell the user to approve task ${result.taskId} in Omnesis, then call get_answer_status with that taskId and waitSeconds: 30 without waiting for a confirmation message. Make at most four waiting calls (two minutes total) for this approval. If still pending, stop and ask the user to tell you when they approved; do not restart the waiting budget.`
      );
    case "denied":
      return `Omnesis did not release an answer (${result.reason}).`;
    default:
      return assertNever(result);
  }
}

/**
 * The text content carries the citations too, for an MCP client that shows
 * its model only text. They are the reviewed citations, so repeating them
 * here discloses nothing the structured result does not.
 */
function withCitations(text: string, citations: AnswerResponseCitations): string {
  const rendered = renderCitationsText(citations ?? []);
  return rendered ? `${text}\n\n${rendered}` : text;
}

type AnswerResponseCitations = Extract<AnswerResponse, { status: "released" }>["citations"];

export function answerToolError(error: unknown) {
  const errorMeta = safeAnswerErrorMeta(error);
  return {
    content: [{ type: "text" as const, text: safeAnswerErrorMessage(error) }],
    isError: true as const,
    ...(errorMeta ? { _meta: { [ANSWER_ERROR_META_KEY]: errorMeta } } : {}),
  };
}

function safeAnswerErrorMeta(
  error: unknown,
): { status: number; code?: string; taskId?: string } | undefined {
  if (!(error instanceof AnswerMcpGatewayError)) return undefined;
  const code = error.code && /^[A-Z][A-Z0-9_]{0,63}$/.test(error.code) ? error.code : undefined;
  const rawTaskId = code === "ANSWER_IN_PROGRESS" ? error.detail?.taskId : undefined;
  const taskId =
    typeof rawTaskId === "string" && /^[A-Za-z0-9_.:-]{1,160}$/.test(rawTaskId)
      ? rawTaskId
      : undefined;
  return {
    status: Math.max(400, Math.min(599, Math.floor(error.status))),
    ...(code ? { code } : {}),
    ...(taskId ? { taskId } : {}),
  };
}

/**
 * Why a question about a watch firing was refused, keyed by the error code the
 * gateway gives it. Fixed sentences only, so they pass through to the agent
 * as they are, where any other refusal is reduced to its status.
 */
export const FIRING_ERROR_MESSAGES = {
  FIRING_NOT_FOUND: "No firing with that id belongs to this connection.",
  FIRING_TEST:
    "That firing was a delivery test Omnesis sent to check that firings reach you: nothing happened, so there is nothing to ask about it.",
  FIRING_UNAVAILABLE: "That firing cannot be asked about right now.",
} as const;

export type FiringErrorCode = keyof typeof FIRING_ERROR_MESSAGES;

function isFiringErrorCode(code: string | null | undefined): code is FiringErrorCode {
  return typeof code === "string" && Object.hasOwn(FIRING_ERROR_MESSAGES, code);
}

export function safeAnswerErrorMessage(error: unknown): string {
  if (error instanceof AnswerMcpGatewayError) {
    if (isFiringErrorCode(error.code)) return FIRING_ERROR_MESSAGES[error.code];
    if (error.status === 401)
      return "Omnesis rejected this MCP credential. Reauthorize the principal and try again.";
    if (error.code === "ANSWER_ACCESS_CHANGED")
      return "Omnesis could not confirm that everything this answer read is still allowed for this connection, so it was not released. Start a fresh request, or ask a narrower question.";
    if (error.status === 403) return "This principal grant does not allow Omnesis Answer.";
    if (error.status === 404)
      return "The requested Omnesis Answer task is unavailable. Ensure the task belongs to this principal.";
    if (
      error.status === 400 &&
      error.code === "BAD_REQUEST" &&
      error.failure === "provider_unavailable"
    )
      return "Omnesis could not complete this answer because its model provider is unavailable. No answer was released.";
    if (error.status === 409 && error.code === "CONFLICT" && error.failure === "task_failed")
      return "That Omnesis Answer task failed without releasing an answer.";
    if (error.status === 409 && error.code === "ANSWER_IN_PROGRESS") {
      const rawTaskId = error.detail?.taskId;
      const taskId =
        typeof rawTaskId === "string" && /^[A-Za-z0-9_.:-]{1,160}$/.test(rawTaskId)
          ? rawTaskId
          : null;
      return taskId
        ? `That idempotent Omnesis Answer task is still running. Retry with the same requestId or call get_answer_status with taskId ${taskId}.`
        : "That idempotent Omnesis Answer task is still running. Retry with the same requestId.";
    }
    if (error.status === 409)
      return "The Omnesis Answer task is not ready or the supplied workflow state conflicts with the existing task.";
    if (error.status === 429 || error.status === 503)
      return "Omnesis is at Answer capacity. Wait briefly, then retry with the same requestId.";
    if (error.failure === "sign_in_ended")
      return "This connection's sign-in ended while Omnesis was working on the request, so nothing was released. The result is kept: refresh the sign-in, then retry with the same requestId to collect it without running the question again.";
    if (error.status >= 500)
      return "Omnesis could not complete the privacy-reviewed answer. Check the gateway and its configured models.";
    return `Omnesis rejected the Answer request (HTTP ${error.status}).`;
  }
  if (error instanceof Error && error.name === "AbortError")
    return "The Omnesis Answer request was cancelled.";
  return "The Omnesis Answer request failed before a privacy-reviewed result could be returned.";
}
