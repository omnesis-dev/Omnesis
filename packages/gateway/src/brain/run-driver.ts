// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The headless Brain run driver — executes one claimed queue run
 * end-to-end on the `SubagentService.runChild` pattern: build an
 * {@link AgentSession} directly (a NON-broadcasting session — nothing
 * here touches the WS fan-out, so background runs never spam clients),
 * subscribe to harvest text / citations / usage, `await send().completion`,
 * and persist the full event stream as an operator transcript.
 *
 * There is deliberately no HTTP surface: runs enter through the queue
 * and results land in storage. The prompt and tool surfaces are
 * injectable seams — the Brain's real per-kind prompts and its
 * loop/brief write-tools plug in here; the defaults below are a minimal
 * generic envelope that keeps the driver testable on its own.
 */

import { z } from "zod";
import {
  AgentSession,
  classifyAgentTurn,
  type ChatBackend,
  type LlmProbe,
  type ToolHandle,
} from "@omnesis/agent";
import { temporalDisposition, type TemporalDisposition } from "./reconcile/temporal-disposition.js";
import { transcriptSafeRunPayload } from "./run-payloads.js";
import { cognitiveWorkflowIdForRun } from "./cognition/workflows.js";
import { maintenanceHttpCompletion, maintenanceHttpToolSelection } from "./knowledge/http-tools.js";
import {
  systemClock,
  type Clock,
  type ClaimedCognitionRun,
  type CognitionRunContextUsage,
  type CognitionRunUsage,
} from "./storage/types.js";
import type {
  AgentContextAssessment,
  AgentEvent,
  AgentTerminalFailure,
  AgentUsage,
  DocRef,
  Logger,
  ToolResult,
} from "@omnesis/core";
import type { FsCognitionTranscriptStore } from "./transcripts.js";

/** Builds the user-message prompt for one claimed run. The per-kind prompt content plugs in here. */
export type CognitionPromptBuilder = (run: ClaimedCognitionRun) => string | Promise<string>;

/** Backend identity supplied to per-run tools after resolution. */
export interface CognitionRunExecutionContext {
  modelId: string;
  /** The tool builder installed the parallel maintenance read prerequisites on this run. */
  onParallelReconciliation?: () => void;
  /** At least one page of text reached the model on a clean turn. The
   * source read guard still has to prove full coverage at one revision. */
  deliveredPages?: ReadonlySet<string>;
  /** Only a normal stop with the exact pair's final line can enter overlap validation. */
  temporalReview?: { outcome: TemporalDisposition; observationAttempted: boolean };
}

/**
 * The default prompt envelope: run identity, attempt number, kind, and
 * the payload reference. Every prompt states the run id and attempt so
 * a re-claimed attempt can reconcile — detect and adopt work already
 * stamped with its own run id instead of duplicating it.
 */
export function defaultCognitionPrompt(run: ClaimedCognitionRun): string {
  const reAttempt =
    run.attempts > 1
      ? " — a previous attempt of this run may have partially completed; before creating anything, check for work already stamped with this run id and adopt it"
      : "";
  return [
    "Background Brain run.",
    `Run id: ${run.id}`,
    `Attempt: ${run.attempts}${reAttempt}`,
    `Kind: ${run.kind}`,
    `Payload: ${JSON.stringify(run.payload ?? {})}`,
  ].join("\n");
}

/** The default (placeholder) system prompt; the real Brain prompt plugs in via the seam. */
function defaultCognitionSystemPrompt(): string {
  return "You are a background agent processing one queued run. Respond concisely.";
}

/**
 * How far one run's conversation may grow. A run whose latest model request
 * reaches the threshold ends once its in-flight tool calls finish, so a
 * successor can continue its durable work from a fresh context.
 */
export interface CognitionContextBudget {
  /** Share of the model's reported input limit the conversation may fill. */
  ratio: number;
  /** Threshold in input tokens when the backend reports no limit. */
  fallbackTokens: number;
}

/** The per-request input size at which a run with this budget hands off. */
export function contextHandoffThreshold(
  budget: CognitionContextBudget,
  context: AgentContextAssessment | undefined,
): number {
  const limit = context?.maxInputTokens ?? context?.contextWindowTokens;
  return limit === undefined ? budget.fallbackTokens : Math.floor(limit * budget.ratio);
}

/** Why a run ended so a fresh context could continue it. */
export type CognitionContextHandoffReason = "context_budget" | "context_window_exceeded";

/** What one executed attempt produced. */
export interface CognitionRunOutcome {
  ok: boolean;
  /** No model attempt was bought; requeue readiness work without spending retry budget. */
  deferredUntil?: number;
  /** Progress already committed; yield without advancing semantic time. */
  continuation?: boolean;
  /** A normal maintenance stop left the batch open. The writer still has to
   * prove that this attempt actually settled more of its assigned frontier. */
  unfinishedMaintenance?: true;
  /** Backend enforced a tool cap, including tool-level Codex refusals. */
  toolLimitReached?: boolean;
  /**
   * The conversation reached its context budget or the model's window. Work
   * already committed stands; only a fresh context can continue the rest.
   */
  contextHandoff?: CognitionContextHandoffReason;
  /** Present when `ok` is false. */
  errorMessage?: string;
  /**
   * Authoritative terminal model failure. Absent for infrastructure and
   * validation failures, which retain the queue's ordinary retry policy.
   */
  failure?: AgentTerminalFailure;
  /** Context-window assessment captured from the authoritative terminal event. */
  context?: AgentContextAssessment;
  /**
   * Model id of the backend that executed the attempt (resolved fresh per
   * run); null when no backend resolved. Spend accounting attributes the
   * attempt's tokens to this model.
   */
  modelId: string | null;
  /** Tokens this attempt consumed (recorded to spend whatever the outcome). */
  usage: CognitionRunUsage | null;
  finalText: string;
  citations: DocRef[];
  /** Document ids delivered whole by `fetch_many` (the bootstrap cross-arc skip). */
  openedDocIds: string[];
}

function wholeDocument(item: ToolResult) {
  if (item.kind !== "document") return;
  const range = item.document.contentRange as { truncated?: unknown } | undefined;
  return range?.truncated === true ? undefined : item;
}

// A batched knowledge_reference uses a structured envelope even when one
// lookup failed. Deferred references are pagination, not failed lookups.
const referenceBatch = z.object({ items: z.array(z.object({ ok: z.boolean() })) });

function hasBatchError(result: ToolResult): boolean {
  if (result.kind === "structured" && result.resultType === "knowledge_reference")
    return referenceBatch.safeParse(result.data).data?.items.some((item) => !item.ok) ?? false;
  return (
    (result.kind === "document.batch" ||
      result.kind === "search.batch" ||
      result.kind === "annotate.batch") &&
    result.items.some((item) => item.kind === "error")
  );
}

/**
 * What a preflight decided before any model turn. `{ deferUntil }` holds the
 * run, without spending an attempt, until that time.
 */
export type CognitionPreflightVerdict =
  "complete" | "continue" | "defer" | "yield" | { deferUntil: number };

type RunValidation = null | string | { kind: "unfinished-maintenance"; message: string };

export interface CognitionRunDriverDeps {
  /**
   * Resolve the `background-agent` chat backend, fresh per run so a
   * live model swap takes effect on the next run. Null (assignment
   * removed mid-flight) fails the attempt softly — the queue retries.
   */
  resolveBackend: () => ChatBackend | null;
  /** Deterministic/System One maintenance preflight, before model/backend resolution. */
  preflight?: (
    run: ClaimedCognitionRun,
    signal?: AbortSignal,
  ) => Promise<CognitionPreflightVerdict>;
  /** Confirms a tool-requested handoff was durably recorded for this run. */
  isRunHandedOff?: (run: ClaimedCognitionRun) => boolean;
  /**
   * The context budget of one run, read when it starts; null leaves the run
   * bounded only by its backend's own limits.
   */
  contextBudget?: (run: ClaimedCognitionRun) => CognitionContextBudget | null;
  transcripts: FsCognitionTranscriptStore;
  log: Logger;
  /**
   * Seam for the Brain's tool surface, built fresh per claimed run
   * so the handles carry the run's id (creates stamp `created_by_run`,
   * ledger appends stamp the run id). Default: no tools.
   */
  buildTools?: (run: ClaimedCognitionRun, context: CognitionRunExecutionContext) => ToolHandle[];
  /** Seam for the per-kind run prompts. Default: the generic envelope. */
  promptBuilder?: CognitionPromptBuilder;
  /** Trusted workflow instructions precede any changing reference context. */
  systemPrompt?: (run?: ClaimedCognitionRun) => string | Promise<string>;
  /**
   * Post-turn completion barrier. A successful model turn is not allowed to
   * settle its queue row until this confirms every required side effect is
   * durably present. Returning a message (or throwing) makes the attempt fail
   * softly so the queue retries. Subscription precision uses this to enforce
   * fail-closed, all-candidates-decided semantics.
   */
  validateRun?: (
    run: ClaimedCognitionRun,
    context: CognitionRunExecutionContext,
  ) => RunValidation | Promise<RunValidation>;
  clock?: Clock;
}

export class CognitionRunDriver {
  private readonly buildTools: (
    run: ClaimedCognitionRun,
    context: CognitionRunExecutionContext,
  ) => ToolHandle[];
  private readonly promptBuilder: CognitionPromptBuilder;
  private readonly systemPrompt: (run?: ClaimedCognitionRun) => string | Promise<string>;
  private readonly clock: Clock;
  /** Per-model-call prompt-cache accounting, at debug level. */
  private readonly cacheLog: Logger;

  constructor(private readonly deps: CognitionRunDriverDeps) {
    this.buildTools = deps.buildTools ?? (() => []);
    this.promptBuilder = deps.promptBuilder ?? defaultCognitionPrompt;
    this.systemPrompt = deps.systemPrompt ?? defaultCognitionSystemPrompt;
    this.clock = deps.clock ?? systemClock;
    this.cacheLog = deps.log.child("cache");
  }

  /**
   * One debug line per model request of a run: how much of its input was
   * fresh and how much the provider served from its prompt cache. A backend
   * that cannot attribute tokens to a request reports them as unknown.
   */
  private cacheProbe(run: ClaimedCognitionRun): LlmProbe {
    const count = (n: number | undefined): string => (n === undefined ? "?" : String(n));
    return (timing) => {
      this.cacheLog.debug(
        `${run.kind} run ${run.id} request ${timing.requestIndex}: fresh input ${count(timing.inputTokens)}, cached ${count(timing.cacheReadTokens)}, output ${count(timing.outputTokens)}`,
      );
    };
  }

  /**
   * Execute one claimed run. Never throws — every path returns an
   * outcome. `signal` (the scheduler's dispose signal) aborts an
   * in-flight model turn on shutdown; the row stays `pending` and is
   * re-claimed on the next boot.
   */
  async execute(
    run: ClaimedCognitionRun,
    opts: { signal?: AbortSignal } = {},
  ): Promise<CognitionRunOutcome> {
    if (this.deps.preflight) {
      try {
        opts.signal?.throwIfAborted();
        const verdict = await this.deps.preflight(run, opts.signal);
        opts.signal?.throwIfAborted();
        if (verdict !== "continue")
          return {
            ok: verdict === "complete",
            modelId: null,
            usage: null,
            finalText: "",
            citations: [],
            openedDocIds: [],
            ...(typeof verdict === "object"
              ? {
                  deferredUntil: verdict.deferUntil,
                  errorMessage: "Maintenance is waiting for the decision model",
                }
              : verdict === "defer" || verdict === "yield"
                ? {
                    deferredUntil: this.clock() + (verdict === "yield" ? 0 : 15000),
                    ...(verdict === "yield" ? { continuation: true } : {}),
                    errorMessage:
                      verdict === "yield"
                        ? "Maintenance advanced; continuing bounded work"
                        : "Maintenance is waiting for current inputs",
                  }
                : {}),
          };
      } catch (error) {
        return {
          ok: false,
          modelId: null,
          usage: null,
          finalText: "",
          citations: [],
          openedDocIds: [],
          // A shutdown before the turn began must not spend the last retry.
          ...(opts.signal?.aborted ? { deferredUntil: this.clock() } : {}),
          errorMessage: error instanceof Error ? error.message : String(error),
        };
      }
    }
    // Deliberately kind-blind: every run kind — including `verification` —
    // resolves the same background-agent backend. Verification runs are agent
    // runs (they re-ground with tools), not entailment-verifier completions;
    // a cheaper per-kind chat role is a future split once the per-mechanism
    // spend data (`cognition_spend`) justifies it.
    const backend = this.deps.resolveBackend();
    if (!backend) {
      // No session ran, so there is no transcript to write.
      return {
        ok: false,
        errorMessage: "background-agent backend unavailable (assignment removed or unresolvable)",
        modelId: null,
        usage: null,
        finalText: "",
        citations: [],
        openedDocIds: [],
      };
    }

    let prompt: string;
    let systemPrompt: string;
    try {
      prompt = await this.promptBuilder(run);
      systemPrompt = await this.systemPrompt(run);
    } catch (err) {
      // Prompt construction may read live derived state (for example the
      // datum's temporal projections). Keep that failure inside the driver's
      // never-throw contract so the queue can retry it like a model failure.
      return {
        ok: false,
        errorMessage: err instanceof Error ? err.message : String(err),
        modelId: backend.model,
        usage: null,
        finalText: "",
        citations: [],
        openedDocIds: [],
      };
    }
    const startedAt = this.clock();
    // A backend can retain the full result for the transcript while cutting
    // its model text. Only an intact, delivered position earns a cross-arc
    // skip. Keep the event-only path for backends without a delivery gate.
    const deliveredWhole = new Set<string>();
    const deliveredText = new Set<string>();
    let deliveryRequired = false;
    let parallelReconciliation = false;
    const handles = this.buildTools(run, {
      modelId: backend.model,
      onParallelReconciliation: () => {
        parallelReconciliation = true;
      },
    });
    const tools = handles.map((tool): ToolHandle => {
      if (tool.name !== "fetch_many") return tool;
      return {
        ...tool,
        async invoke(args, context) {
          const result = await tool.invoke(args, context);
          if (context.deliverDocumentRead && result.kind === "document.batch") {
            deliveryRequired = true;
            const requested = (args as { documents?: unknown[] } | undefined)?.documents;
            for (const [index, item] of result.items.entries()) {
              const whole = wholeDocument(item);
              if (item.kind !== "document" || item.document.id !== item.ref.documentId) continue;
              const id = item.ref.documentId;
              const request = requested?.[index] as { documentId?: unknown } | undefined;
              if (request?.documentId !== id) continue;
              const text =
                typeof item.document.content === "string" && item.document.content.length > 0;
              context.deliverDocumentRead(
                id,
                () => {
                  if (whole) deliveredWhole.add(id);
                  if (text) deliveredText.add(id);
                },
                index,
              );
            }
          }
          return result;
        },
      };
    });
    const session = new AgentSession({
      sessionId: `loop-agent-run-${run.id}-a${run.attempts}`,
      backend,
      tools,
      systemPrompt,
      // Stable per workflow, never per run: every run of one workflow shares
      // trusted instruction prefix and permission-scoped tool schemas.
      // Changing reference context follows those instructions.
      promptCacheKey: cognitionPromptCacheKey(run),
      requestHeaders: cognitionRequestHeaders(run),
    });

    const events: Array<{ type: string; payload: unknown }> = [];
    const citations = new Map<string, DocRef>();
    const usage: AgentUsage = {};
    let sawUsage = false;
    let liveUsage: AgentUsage | undefined;
    let toolCalls = 0;
    let toolErrors = 0;
    let batchError = false;
    let observationAttempted = false;
    const deliveredPages = new Set<string>();
    let toolLimitReached = false;
    let handedOff = false;
    const contextBudget = this.deps.contextBudget?.(run) ?? null;
    // The latest live context reading and the largest request input seen.
    let liveContext: AgentContextAssessment | undefined;
    let peakInputTokens: number | undefined;
    let contextBudgetReached = false;
    let contextBudgetHandoff = false;
    // Tool calls started but not yet answered. A run over its budget stops
    // only once these settle, so the response that crossed the line still
    // lands its writes. In-process backends then send no further request; a
    // runtime that owns its own loop (Codex, Claude Code) may already have sent
    // one, or report the reading after the tools ran and stop a response later.
    const outstandingTools = new Set<string>();
    // The documents each in-flight `fetch_many` asked for, in request order.
    const requestedDocs = new Map<string, unknown[]>();
    let pendingText = "";
    let finalText = "";
    // Some backends stream prose, run a tool, then resume in the same
    // message without a newline. Keep the transcript intact. Only the
    // answer after the last tool can acknowledge what it found.
    let answerOffset = 0;
    const openedDocIds = new Set<string>();

    const unsubscribe = session.subscribe((event: AgentEvent) => {
      events.push({ type: event.type, payload: event.payload });
      switch (event.type) {
        case "agent.message.start":
          answerOffset = pendingText.length;
          break;
        case "agent.text.delta":
          pendingText += event.payload.delta;
          break;
        case "agent.citation":
          citations.set(refKey(event.payload.ref), event.payload.ref);
          break;
        case "agent.citations.update":
          for (const ref of event.payload.added) citations.set(refKey(ref), ref);
          break;
        case "agent.tool.start": {
          answerOffset = pendingText.length;
          toolCalls += 1;
          observationAttempted ||= event.payload.tool === "observation_note";
          outstandingTools.add(event.payload.toolCallId);
          if (event.payload.tool === "fetch_many") {
            const args = event.payload.args as { documents?: unknown[] } | undefined;
            requestedDocs.set(event.payload.toolCallId, args?.documents ?? []);
          }
          break;
        }
        case "agent.tool.result": {
          answerOffset = pendingText.length;
          if (event.payload.result.kind === "error") toolErrors += 1;
          outstandingTools.delete(event.payload.toolCallId);
          // Track which documents the run read whole, so a bootstrap run that
          // pulls an older document in to resolve an arc can mark it processed
          // too — it never earns its own run (the cross-arc skip). A document
          // read only in part, or not at all, keeps its own run.
          const requested = requestedDocs.get(event.payload.toolCallId);
          requestedDocs.delete(event.payload.toolCallId);
          const result = event.payload.result;
          batchError ||= hasBatchError(result);
          if (requested && result.kind === "document.batch")
            result.items.forEach((item, index) => {
              const id = (requested[index] as { documentId?: unknown } | null)?.documentId;
              const whole = wholeDocument(item);
              if (
                typeof id === "string" &&
                item.kind === "document" &&
                item.ref.documentId === id &&
                item.document.id === id
              ) {
                if (whole) openedDocIds.add(id);
                if (typeof item.document.content === "string" && item.document.content.length)
                  deliveredPages.add(id);
              }
            });
          if (
            event.payload.result.kind === "error" &&
            event.payload.result.code === "maintenance_handoff" &&
            this.deps.isRunHandedOff?.(run)
          ) {
            handedOff = true;
          }
          // Chat Completions executes all siblings before reporting any
          // result. Record the already committed writes before canceling
          // so the session does not replace their results with aborts.
          if (handedOff && (backend.name !== "http" || outstandingTools.size === 0))
            session.cancel();
          if (
            event.payload.result.kind === "error" &&
            event.payload.result.code === "tool_iteration_cap"
          ) {
            toolLimitReached = true;
            // A background run cannot make progress through further refused
            // calls. Stop inference; durable continuation is owned by the drainer.
            session.cancel();
          }
          if (
            contextBudgetReached &&
            !toolLimitReached &&
            !handedOff &&
            outstandingTools.size === 0
          ) {
            contextBudgetHandoff = true;
            session.cancel();
          }
          break;
        }
        case "agent.usage.update": {
          // This protocol event is cumulative for the turn, never a delta.
          liveUsage = { ...event.payload.usage };
          const reading = event.payload.context;
          if (reading) {
            liveContext = reading;
            const largest = reading.peakInputTokens ?? reading.inputTokens;
            if (largest !== undefined) peakInputTokens = Math.max(peakInputTokens ?? 0, largest);
            if (
              contextBudget &&
              reading.inputTokens !== undefined &&
              reading.inputTokens >= contextHandoffThreshold(contextBudget, reading)
            )
              contextBudgetReached = true;
          }
          break;
        }
        case "agent.message.end": {
          finalText = pendingText.trim() || finalText;
          const u = event.payload.usage;
          if (u) {
            sawUsage = true;
            usage.inputTokens = (usage.inputTokens ?? 0) + (u.inputTokens ?? 0);
            usage.outputTokens = (usage.outputTokens ?? 0) + (u.outputTokens ?? 0);
            usage.cacheReadTokens = (usage.cacheReadTokens ?? 0) + (u.cacheReadTokens ?? 0);
            usage.cacheCreationTokens =
              (usage.cacheCreationTokens ?? 0) + (u.cacheCreationTokens ?? 0);
          }
          break;
        }
        default:
          break;
      }
    });

    let ok = true;
    let normalStop = false;
    let unfinishedMaintenance = false;
    let errorMessage: string | undefined;
    let failure: AgentTerminalFailure | undefined;
    let context: AgentContextAssessment | undefined;
    try {
      const { completion } = session.send(prompt, {
        ...(opts.signal ? { signal: opts.signal } : {}),
        ...(backend.name === "http"
          ? {
              httpToolSelection: maintenanceHttpToolSelection(run, tools, parallelReconciliation),
              httpToolCompletesTurn: maintenanceHttpCompletion(run, tools),
            }
          : {}),
        llmProbe: this.cacheProbe(run),
      });
      const terminal = await completion;
      context = terminal.context;
      normalStop = terminal.stopReason === "end_turn";
      const turn = classifyAgentTurn(terminal);
      if (turn.status === "failed") {
        ok = false;
        failure = turn.failure;
        errorMessage = turn.failure.message;
      }
    } catch (err) {
      ok = false;
      errorMessage = err instanceof Error ? err.message : String(err);
    } finally {
      unsubscribe();
    }

    // A backend may emit the full transcript first, then confirm which
    // bodies reached the model on its next response. Only now are both
    // sides known. A later cut or unmatched result cannot grant a read.
    if (deliveryRequired) {
      for (const id of openedDocIds) if (!deliveredWhole.has(id)) openedDocIds.delete(id);
      for (const id of deliveredPages) if (!deliveredText.has(id)) deliveredPages.delete(id);
    }

    if (toolLimitReached || contextBudgetHandoff || handedOff) {
      // AgentSession suppresses provider events after authoritative cancellation.
      // Preserve the latest already-observed cumulative spend, without adding it
      // to intermediate message totals. Unreported post-cancel spend is unknown.
      if (liveUsage) {
        for (const key of [
          "inputTokens",
          "outputTokens",
          "cacheReadTokens",
          "cacheCreationTokens",
        ] as const)
          delete usage[key];
        Object.assign(usage, liveUsage);
        sawUsage = true;
      }
    }
    if (toolLimitReached || contextBudgetHandoff) {
      ok = false;
      failure = toolLimitReached
        ? {
            code: "tool_iteration_cap",
            message: "Background run reached its tool-call budget",
            retryable: false,
            backend: backend.name,
            model: backend.model,
          }
        : {
            code: "context_budget",
            message: "Background run reached its context budget",
            retryable: false,
            backend: backend.name,
            model: backend.model,
          };
      errorMessage = failure.message;
    }
    // A cancelled turn carries no terminal reading; the live one stands in.
    context ??= liveContext;
    // Only a trusted durable handoff turns this system cancellation into success.
    // Ordinary aborts and failed tools retain their existing failure semantics.
    if (handedOff && this.deps.isRunHandedOff?.(run)) {
      ok = true;
      failure = undefined;
      errorMessage = undefined;
    }
    // A trusted durable handoff succeeded; only a failed run hands its context on.
    const contextHandoff: CognitionContextHandoffReason | undefined = ok
      ? undefined
      : contextBudgetHandoff && !toolLimitReached
        ? "context_budget"
        : failure?.code === "context_window_exceeded"
          ? "context_window_exceeded"
          : undefined;
    const disposition = ok ? temporalDisposition(run, pendingText.slice(answerOffset)) : null;
    if (
      disposition === "missing" ||
      (disposition && (!normalStop || outstandingTools.size > 0 || !this.deps.validateRun))
    ) {
      ok = false;
      errorMessage =
        "Missing final disposition or unfinished review of the presented time-overlap pair.";
    } else if (ok && this.deps.validateRun) {
      try {
        const clean = toolErrors === 0 && !batchError && !handedOff && outstandingTools.size === 0;
        const verdict = await this.deps.validateRun(run, {
          modelId: backend.model,
          ...(clean ? { deliveredPages } : {}),
          ...(disposition
            ? { temporalReview: { outcome: disposition, observationAttempted } }
            : {}),
        });
        if (verdict !== null) {
          ok = false;
          errorMessage = typeof verdict === "string" ? verdict : verdict.message;
          // A clean early stop can yield work. Never trust the model's
          // progress report or promote a failed or canceled turn.
          unfinishedMaintenance =
            typeof verdict !== "string" &&
            verdict.kind === "unfinished-maintenance" &&
            run.kind === "synthesis" &&
            normalStop &&
            clean &&
            toolCalls > 0 &&
            !opts.signal?.aborted;
        }
      } catch (err) {
        ok = false;
        errorMessage = err instanceof Error ? err.message : String(err);
      }
    }

    const contextUsage = cognitionContextUsage(context, peakInputTokens);
    const runUsage: CognitionRunUsage | null =
      sawUsage || toolCalls > 0
        ? {
            ...toCognitionRunUsage(usage),
            ...(contextUsage ? { context: contextUsage } : {}),
            toolCalls,
            toolErrors,
          }
        : null;
    const finishedAt = this.clock();
    try {
      await this.deps.transcripts.saveAsync({
        runId: run.id,
        attempt: run.attempts,
        kind: run.kind,
        // The queue row's payload is cleared when the run settles; this
        // copy keeps the operator decision view able to say which datum
        // (or brief / source / prompt) the run was about. Persisted via
        // the transcript-safe projection — the transient prior-content
        // snapshot must never outlive the queue row.
        payload: transcriptSafeRunPayload(run.payload),
        startedAt,
        finishedAt,
        prompt,
        events,
        finalText,
        outcome: ok ? "completed" : "failed",
        ...(errorMessage !== undefined ? { errorMessage } : {}),
        ...(failure !== undefined ? { failureCode: failure.code } : {}),
        ...(context !== undefined ? { context } : {}),
        usage: runUsage,
      });
    } catch (err) {
      // Losing a debug artifact must not fail (and re-run) the agent's
      // real work — but say so loudly.
      this.deps.log.warn(
        `transcript write failed for run ${run.id} attempt ${run.attempts}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }

    return {
      ok,
      ...(errorMessage !== undefined ? { errorMessage } : {}),
      ...(failure !== undefined ? { failure } : {}),
      ...(toolLimitReached ? { toolLimitReached: true } : {}),
      ...(contextHandoff ? { contextHandoff } : {}),
      ...(unfinishedMaintenance ? { unfinishedMaintenance: true } : {}),
      ...(context !== undefined ? { context } : {}),
      modelId: backend.model,
      usage: runUsage,
      finalText,
      citations: [...citations.values()],
      openedDocIds: [...openedDocIds],
    };
  }
}

/**
 * The prompt-cache routing key shared by every run of one workflow. Keyed on
 * the workflow rather than the kind because the workflows within one kind
 * differ in their tools and instructions, so they share no cacheable prefix.
 */
export function cognitionPromptCacheKey(
  run: Pick<ClaimedCognitionRun, "kind" | "payload">,
): string {
  return `omnesis-cognition:${cognitiveWorkflowIdForRun(run.kind, run.payload)}`;
}

/**
 * HTTP headers attached to every model request of a Brain run so an external
 * training proxy (OpenEnv / Harbor) can group requests by run, continuation
 * lineage (after `context_budget` / `tool_iteration_cap` handoffs), batch, and
 * rollout without touching the JSON request body.
 */
export function cognitionRequestHeaders(
  run: Pick<ClaimedCognitionRun, "id" | "kind" | "payload">,
  env: NodeJS.ProcessEnv = process.env,
): Record<string, string> {
  const headers: Record<string, string> = {
    "X-Omnesis-Run-Id": run.id,
    "X-Omnesis-Run-Kind": run.kind,
  };
  if (run.payload !== null && typeof run.payload === "object") {
    const payload = run.payload as { continuedFromRunId?: unknown; batchId?: unknown };
    if (typeof payload.continuedFromRunId === "string" && payload.continuedFromRunId.length > 0) {
      headers["X-Omnesis-Parent-Run-Id"] = payload.continuedFromRunId;
    }
    if (typeof payload.batchId === "string" && payload.batchId.length > 0) {
      headers["X-Omnesis-Batch-Id"] = payload.batchId;
    }
  }
  const rolloutId = env.OMNESIS_ROLLOUT_ID?.trim();
  if (rolloutId) headers["X-Omnesis-Rollout-Id"] = rolloutId;
  return headers;
}

/**
 * Collapse the agent-protocol usage shape into the queue's shape:
 * `promptTokens` stays the input-side TOTAL (fresh input + cache reads +
 * cache creation) so day totals remain comparable across rows written
 * before the cache split, with the cached portions carried alongside as
 * subsets for hit-rate and pricing visibility. Exported as the one
 * canonical collapse — every lane that records `AgentUsage` into
 * `cognition_spend` (interactive turns, sub-agents) goes through it so
 * prompt-token semantics never drift between mechanisms.
 */
export function toCognitionRunUsage(u: AgentUsage): CognitionRunUsage {
  return {
    promptTokens: (u.inputTokens ?? 0) + (u.cacheReadTokens ?? 0) + (u.cacheCreationTokens ?? 0),
    completionTokens: u.outputTokens ?? 0,
    cacheReadTokens: u.cacheReadTokens ?? 0,
    cacheCreationTokens: u.cacheCreationTokens ?? 0,
  };
}

/** An attempt's context occupancy for its run record; null when nothing was reported. */
function cognitionContextUsage(
  context: AgentContextAssessment | undefined,
  livePeak: number | undefined,
): CognitionRunContextUsage | null {
  const peak = Math.max(livePeak ?? 0, context?.peakInputTokens ?? context?.inputTokens ?? 0);
  const window = context?.maxInputTokens ?? context?.contextWindowTokens;
  const usage: CognitionRunContextUsage = {
    ...(peak > 0 ? { peakInputTokens: peak } : {}),
    ...(context?.inputTokens !== undefined ? { lastInputTokens: context.inputTokens } : {}),
    ...(window !== undefined ? { contextWindowTokens: window } : {}),
  };
  return Object.keys(usage).length > 0 ? usage : null;
}

function refKey(ref: DocRef): string {
  return `${ref.sourceType}:${ref.sourceId}:${ref.documentId}`;
}
