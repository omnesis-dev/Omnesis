// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { AgentSession, classifyAgentTurn, type ChatBackend, type ToolHandle } from "@omnesis/agent";
import { z } from "zod";
import { observeSessionForAnswerProfile, type AnswerProfiler } from "./answer-profile.js";
import {
  answerCitationReductionSchema,
  applyCitationReductions,
  MAX_ANSWER_CITATIONS,
  type AnswerCitationReduction,
} from "./answer-citations.js";
import type {
  AgentMessageEndEvent,
  AgentTerminalFailure,
  RateLimitPatience,
  ToolResult,
} from "@omnesis/core";
import type { AnswerCitation, PrivacyFinding } from "@omnesis/types/privacy";

export const MAX_PRIVACY_REVIEW_OUTPUT_BYTES = 256 * 1024;
export const MAX_PRIVACY_FINDING_DESCRIPTION_CHARACTERS = 2_000;

/**
 * A reduction of an answer at least this long that keeps less than this share of
 * it is questioned once. Removing details from a long answer leaves most of it;
 * a rewrite this short more often describes the rest than contains it.
 */
const ELIDED_REDUCTION_MIN_CANDIDATE_CHARACTERS = 1_000;
const ELIDED_REDUCTION_KEPT_SHARE = 0.3;

const NON_REDUCTION_REDUCED_ANSWER_ISSUE = "reducedAnswer is only valid for reduce";
const NON_REDUCTION_CITATION_REDUCTIONS_ISSUE = "citationReductions is only valid for reduce";

const findingSchema = z
  .object({
    category: z.string().min(1).max(80),
    detailLevel: z.enum(["existence", "summary", "exact", "original"]),
    subject: z.enum(["user", "other_person", "multiple_people", "unknown"]),
    disposition: z.enum(["allow", "reduce", "approval", "deny"]),
    description: z.string().min(1).max(MAX_PRIVACY_FINDING_DESCRIPTION_CHARACTERS),
  })
  .strict();

export interface ValidatedReviewerOutput {
  decision: "allow" | "reduce" | "ask" | "deny";
  confidence: number;
  findings: PrivacyFinding[];
  rationale: string;
  /** Present only for `reduce`; absent there means the answer text is released as reviewed. */
  reducedAnswer?: string;
  /** Present only for `reduce`, naming citations by their one-based envelope position. */
  citationReductions?: AnswerCitationReduction[];
}

/**
 * The submission schema for one review. It knows how many citations the
 * envelope carried, so a reduction naming a citation that does not exist is
 * sent back for correction rather than silently ignored.
 */
function reviewerOutputSchema(candidate: ReviewedCandidate) {
  const citationCount = candidate.citations.length;
  return z
    .object({
      decision: z.enum(["allow", "reduce", "ask", "deny"]),
      confidence: z.number().min(0).max(1),
      findings: z.array(findingSchema).max(50),
      rationale: z.string().min(1).max(2_000),
      reducedAnswer: z.union([z.string().max(200_000), z.null()]).optional(),
      citationReductions: z
        .union([z.array(answerCitationReductionSchema).max(MAX_ANSWER_CITATIONS), z.null()])
        .optional(),
    })
    .strict()
    .superRefine((value, ctx) => {
      const hasReducedAnswer =
        typeof value.reducedAnswer === "string" && value.reducedAnswer.trim().length > 0;
      const hasCitationReductions =
        Array.isArray(value.citationReductions) && value.citationReductions.length > 0;
      if (value.decision === "reduce" && !hasReducedAnswer && !hasCitationReductions) {
        ctx.addIssue({
          code: "custom",
          path: ["reducedAnswer"],
          message: "reduce requires reducedAnswer or citationReductions",
        });
      }
      // Echoing the candidate beside another decision asks for nothing. Rejecting
      // it would make the reviewer decide again over a formality.
      if (
        value.decision !== "reduce" &&
        hasReducedAnswer &&
        value.reducedAnswer?.trim() !== candidate.answer.trim()
      ) {
        ctx.addIssue({
          code: "custom",
          path: ["reducedAnswer"],
          message: NON_REDUCTION_REDUCED_ANSWER_ISSUE,
        });
      }
      if (
        value.decision !== "reduce" &&
        !leavesCitationsAlone(candidate.citations, value.citationReductions ?? [])
      ) {
        ctx.addIssue({
          code: "custom",
          path: ["citationReductions"],
          message: NON_REDUCTION_CITATION_REDUCTIONS_ISSUE,
        });
      }
      value.citationReductions?.forEach((reduction, index) => {
        if (reduction.citation > citationCount) {
          ctx.addIssue({
            code: "custom",
            path: ["citationReductions", index, "citation"],
            message: `there are ${citationCount} candidate citations`,
          });
        }
      });
    })
    .transform(({ reducedAnswer, citationReductions, ...value }): ValidatedReviewerOutput => {
      if (value.decision !== "reduce") return value;
      return {
        ...value,
        ...(typeof reducedAnswer === "string" && reducedAnswer.trim().length > 0
          ? { reducedAnswer }
          : {}),
        ...(citationReductions && citationReductions.length > 0 ? { citationReductions } : {}),
      };
    });
}

export interface PrivacyReviewSubmissionRun {
  rawModelOutput: string | null;
  parsedModelOutput: ValidatedReviewerOutput | null;
  invalidReason: string | null;
}

interface ReviewedCandidate {
  answer: string;
  citations: readonly AnswerCitation[];
}

interface SubmissionState {
  rawModelOutput: string | null;
  parsedModelOutput: ValidatedReviewerOutput | null;
  /** A well-formed review that disagrees with itself or the candidate, sent back once. */
  contradictory: ValidatedReviewerOutput | null;
  invalidReason: string | null;
}

export class PrivacyReviewSubmissionError extends Error {
  override readonly name = "PrivacyReviewSubmissionError";

  constructor(readonly failure: AgentTerminalFailure) {
    super(failure.message);
  }
}

export async function runPrivacyReviewSubmission(
  backend: ChatBackend,
  sessionId: string,
  systemPrompt: string,
  payload: string,
  signal: AbortSignal | undefined,
  options: {
    /**
     * Profiling sink for the MCP Answer `profiling` flag. Records the
     * reviewer's per-request LLM timings and its (trivial, in-process)
     * submission tool calls.
     */
    profiler?: AnswerProfiler;
    /** How long the review may wait out a provider rate limit; absent keeps the default. */
    rateLimitPatience?: RateLimitPatience;
    /** The candidate the envelope carries. */
    candidate: ReviewedCandidate;
  },
): Promise<PrivacyReviewSubmissionRun> {
  const state: SubmissionState = {
    rawModelOutput: null,
    parsedModelOutput: null,
    contradictory: null,
    invalidReason: null,
  };
  const session = new AgentSession({
    sessionId,
    backend,
    tools: [makeSubmissionTool(state, options.candidate)],
    systemPrompt,
    ...(options.rateLimitPatience ? { rateLimitPatience: options.rateLimitPatience } : {}),
  });
  let outputBytes = 0;
  let outputLimitExceeded = false;
  let textOutput = "";
  const stopProfilingObservation = options.profiler
    ? observeSessionForAnswerProfile(
        (subscriber) => session.subscribe(subscriber),
        options.profiler,
      )
    : undefined;
  const unsubscribe = session.subscribe((event) => {
    if (event.type === "agent.text.delta") {
      outputBytes += Buffer.byteLength(event.payload.delta, "utf8");
      if (outputBytes > MAX_PRIVACY_REVIEW_OUTPUT_BYTES) {
        outputLimitExceeded = true;
        session.cancel();
      } else {
        textOutput += event.payload.delta;
      }
    }
  });
  let terminal: AgentMessageEndEvent | null = null;
  try {
    try {
      const profiler = options.profiler;
      terminal = await session.send(payload, {
        signal,
        ...(profiler ? { llmProbe: (timing) => profiler.recordLlmCall("reviewer", timing) } : {}),
      }).completion;
    } catch (err) {
      if (!outputLimitExceeded) throw err;
    }
  } finally {
    unsubscribe();
    stopProfilingObservation?.();
  }
  if (outputLimitExceeded) throw new Error("privacy review output exceeded its size limit");
  if (terminal === null) throw new Error("privacy review ended without a terminal event");
  const turn = classifyAgentTurn(terminal);
  // An accepted review is complete. What the turn does after it, such as ending
  // with an empty message that a provider reports as a failure, changes nothing.
  if (turn.status === "failed" && state.parsedModelOutput === null) {
    throw new PrivacyReviewSubmissionError(turn.failure);
  }
  // A contradiction the reviewer left standing is still its review: the caller
  // resolves it to the stricter reading.
  if (state.parsedModelOutput === null && state.contradictory !== null) {
    state.parsedModelOutput = state.contradictory;
    state.rawModelOutput = JSON.stringify(state.contradictory);
    state.invalidReason = null;
  }
  if (state.parsedModelOutput === null) {
    if (state.rawModelOutput === null && textOutput.trim().length > 0) {
      state.rawModelOutput = textOutput;
    }
    state.invalidReason ??=
      "Privacy reviewer ended without an accepted submit_privacy_review tool call.";
  }
  return state;
}

function makeSubmissionTool(state: SubmissionState, candidate: ReviewedCandidate): ToolHandle {
  const schema = reviewerOutputSchema(candidate);
  return {
    name: "submit_privacy_review",
    description:
      "Submit the final privacy classification. This is the only valid way to complete the " +
      "review. If the tool returns an error, correct the rejected arguments and call it again " +
      "within this same turn.",
    schema,
    summarize: () => "privacy review submission",
    // eslint-disable-next-line @typescript-eslint/require-await -- synchronous state capture behind the async ToolHandle contract
    async invoke(args): Promise<ToolResult> {
      if (state.parsedModelOutput !== null) {
        return {
          kind: "error",
          code: "privacy_review_already_submitted",
          message: "A valid privacy review is already recorded. End the turn now.",
        };
      }

      const raw = serializeArguments(args);
      if (raw === null || Buffer.byteLength(raw, "utf8") > MAX_PRIVACY_REVIEW_OUTPUT_BYTES) {
        state.rawModelOutput = null;
        state.invalidReason =
          "submit_privacy_review arguments exceeded the privacy review size limit.";
        return {
          kind: "error",
          code: "privacy_review_output_too_large",
          message: "The submission is too large. Shorten it and call submit_privacy_review again.",
        };
      }
      state.rawModelOutput = raw;

      const validated = schema.safeParse(args);
      if (!validated.success) {
        state.invalidReason = formatValidationFailure(validated.error);
        return {
          kind: "error",
          code: "privacy_review_invalid",
          message: `${state.invalidReason} Correct the arguments and call submit_privacy_review again.`,
        };
      }

      const contradiction = state.contradictory
        ? null
        : (contradictionOf(validated.data) ??
          emptyReductionOf(validated.data, candidate) ??
          elidedReductionOf(validated.data, candidate));
      if (contradiction) {
        state.contradictory = validated.data;
        state.invalidReason = contradiction;
        return {
          kind: "error",
          code: "privacy_review_contradictory",
          message: `${contradiction} Correct whichever is wrong and call submit_privacy_review again.`,
        };
      }

      state.parsedModelOutput = validated.data;
      state.invalidReason = null;
      return {
        kind: "structured",
        resultType: "privacy_review.accepted",
        data: { accepted: true, message: "Privacy review accepted. End the turn now." },
      };
    },
  };
}

/**
 * How a review's findings contradict its decision, or null when they agree.
 * Without a correction the stricter of the two stands, which holds or denies an
 * answer over a label: a detail the reduction removed, marked with what the
 * policy says about it instead of what was done.
 */
function contradictionOf(output: ValidatedReviewerOutput): string | null {
  const { decision, findings } = output;
  if (decision === "deny") return null;
  if (decision === "ask") {
    return findings.some(({ disposition }) => disposition === "deny")
      ? 'The decision is "ask" but a finding is marked "deny", which refuses the whole answer even if the user would approve it. Mark a detail the policy says to remove "reduce" and one that needs approval "approval"; if the policy forbids what the request is about even with approval, choose "deny".'
      : null;
  }
  if (findings.length === 0) return `"${decision}" needs at least one finding.`;
  const stricter = findings.find(
    ({ disposition }) =>
      disposition === "approval" ||
      disposition === "deny" ||
      (decision === "allow" && disposition === "reduce"),
  );
  if (!stricter) return null;
  return decision === "reduce"
    ? `The decision is "reduce" but a finding is marked "${stricter.disposition}". Mark a detail your reduction removes "reduce"; if the detail is still in the reduced answer or its citations, choose "ask" or "deny" instead.`
    : `The decision is "allow" but a finding is marked "${stricter.disposition}". Findings describe the candidate exactly as given: drop one about a detail that is not in it; if the detail is there, choose the decision that finding calls for.`;
}

/** Whether the reductions withhold only what the citations already lack. */
function leavesCitationsAlone(
  citations: readonly AnswerCitation[],
  reductions: readonly AnswerCitationReduction[],
): boolean {
  const kept = applyCitationReductions(citations, reductions);
  return JSON.stringify(kept) === JSON.stringify(citations);
}

/**
 * Why a "reduce" removes nothing from the candidate, or null when it does. A
 * reviewer of an already reduced answer may ask again for what is gone, which
 * would hold or refuse an answer that no longer contains it.
 */
function emptyReductionOf(
  output: ValidatedReviewerOutput,
  candidate: ReviewedCandidate,
): string | null {
  if (output.decision !== "reduce") return null;
  const text = output.reducedAnswer ?? candidate.answer;
  if (text.trim() !== candidate.answer.trim()) return null;
  if (!leavesCitationsAlone(candidate.citations, output.citationReductions ?? [])) return null;
  return 'The decision is "reduce" but the reduction changes nothing: the text is the same and every citation field it withholds is already absent. If a restricted detail is still there, return the answer without it or withhold the field that carries it, or choose "ask" or "deny"; if none is, choose "allow".';
}

/**
 * Why a "reduce" may have left out more than it meant to, or null. The caller
 * gets the reduced text and nothing else, so one that says the other entries
 * are unchanged instead of listing them loses them. A reviewer that did mean it
 * submits the same reduction again and it stands.
 */
function elidedReductionOf(
  output: ValidatedReviewerOutput,
  candidate: ReviewedCandidate,
): string | null {
  if (output.decision !== "reduce" || output.reducedAnswer === undefined) return null;
  const before = candidate.answer.trim().length;
  const after = output.reducedAnswer.trim().length;
  if (before < ELIDED_REDUCTION_MIN_CANDIDATE_CHARACTERS) return null;
  if (after >= before * ELIDED_REDUCTION_KEPT_SHARE) return null;
  return `The reducedAnswer has ${after} of the candidate's ${before} characters. It replaces the whole answer and is all the reader receives, so it must contain everything that may be sent, written out in full, and never refer to text it leaves out. If something that may be sent is missing, add it; if all of the rest is restricted, submit the same reduction again.`;
}

function serializeArguments(args: unknown): string | null {
  try {
    const serialized = JSON.stringify(args);
    return typeof serialized === "string" ? serialized : null;
  } catch {
    return null;
  }
}

function formatValidationFailure(error: z.ZodError): string {
  const issues = error.issues.slice(0, 3).map((issue) => {
    const path = issue.path.length > 0 ? issue.path.join(".") : "arguments";
    return `${path}: ${issue.message}`;
  });
  return `submit_privacy_review rejected its arguments${
    issues.length > 0 ? ` (${issues.join("; ")})` : ""
  }.`;
}
