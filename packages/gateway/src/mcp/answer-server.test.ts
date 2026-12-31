// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, it } from "vitest";

import { ANSWER_PROFILE_META_KEY } from "../privacy/answer-profile.js";
import {
  ANSWER_MCP_INSTRUCTIONS,
  ANSWER_ERROR_META_KEY,
  AnswerMcpGatewayError,
  answerToolError,
  answerOutputSchema,
  answerStatusInputSchema,
  answerToolResult,
  askOmnesisFiringInputSchema,
  askOmnesisInputSchema,
  FIRING_ERROR_MESSAGES,
  safeAnswerErrorMessage,
} from "./answer-server.js";

describe("Answer MCP privacy projection", () => {
  it("advertises and renders pending receipts without private answer content", () => {
    const pending = { status: "pending" as const, taskId: "task_fictional" };
    expect(answerOutputSchema.safeParse(pending).success).toBe(true);
    const result = answerToolResult(pending);
    expect(result.structuredContent).toEqual(pending);
    expect(result.content[0]?.text).toContain("get_answer_status");
    expect(result.content[0]?.text).toContain("task_fictional");
  });

  it("never exposes held answer content", () => {
    const result = answerToolResult({
      status: "approval_required",
      workflowId: "wf_fictional",
      conversationId: "conv_fictional",
      taskId: "task_fictional",
      approvalId: "approval_fictional",
      approvalExpiresAt: 1_800_000_000_000,
    });
    expect(JSON.stringify(result)).not.toContain("candidate");
    expect(result.content[0]?.text).toContain("No private answer content was returned");
    expect(ANSWER_MCP_INSTRUCTIONS).toContain("held for approval");
  });

  it("maps released, reduced and denied results without extra fields", () => {
    expect(
      answerToolResult({
        status: "released",
        workflowId: "wf_fictional",
        conversationId: "conv_fictional",
        taskId: "task_fictional",
        releaseId: "release_fictional",
        answer: "Fictional released answer.",
      }).content[0]?.text,
    ).toBe("Fictional released answer.");
    expect(
      answerToolResult({
        status: "released_with_reductions",
        workflowId: "wf_fictional",
        conversationId: "conv_fictional",
        taskId: "task_fictional",
        releaseId: "release_fictional",
        answer: "Reduced fictional answer.",
        reductions: ["Removed a private identifier."],
      }).content[0]?.text,
    ).toContain("released this answer with reductions");
    expect(
      answerToolResult({
        status: "denied",
        workflowId: "wf_fictional",
        conversationId: "conv_fictional",
        taskId: "task_fictional",
        reason: "privacy_policy",
      }).content[0]?.text,
    ).toContain("did not release");
  });

  it("carries released citations in the structured result and lists them in the text", () => {
    const released = {
      status: "released" as const,
      workflowId: "wf_fictional",
      conversationId: "conv_fictional",
      taskId: "task_fictional",
      releaseId: "release_fictional",
      answer: "The budget review is on Tuesday.",
      citations: [
        {
          documentId: "doc_budget",
          sourceType: "gmail",
          title: "Q4 budget review",
          sourceUrl: "https://mail.example.com/message/budget",
        },
      ],
    };
    const result = answerToolResult(released);
    expect(answerOutputSchema.safeParse(result.structuredContent).success).toBe(true);
    expect(result.content[0]?.text).toBe(
      [
        "The budget review is on Tuesday.",
        "",
        "Sources:",
        "1. Q4 budget review · gmail",
        "   Link: https://mail.example.com/message/budget",
      ].join("\n"),
    );
    expect(
      answerOutputSchema.safeParse({
        ...released,
        citations: [{ ...released.citations[0], quote: "Not a released field." }],
      }).success,
    ).toBe(false);
  });

  it("sanitizes gateway failures and validates reflected task handles", () => {
    const privateBody = "private gateway body must not cross";
    const serverError = answerToolError(
      new AnswerMcpGatewayError(500, "INTERNAL_ERROR", { body: privateBody }),
    );
    expect(JSON.stringify(serverError)).not.toContain(privateBody);
    expect(serverError._meta?.[ANSWER_ERROR_META_KEY]).toEqual({
      status: 500,
      code: "INTERNAL_ERROR",
    });

    expect(
      answerToolError(new AnswerMcpGatewayError(403, null, null))._meta?.[ANSWER_ERROR_META_KEY],
    ).toEqual({ status: 403 });

    const runningError = answerToolError(
      new AnswerMcpGatewayError(409, "ANSWER_IN_PROGRESS", {
        taskId: "task_fictional-123",
        body: privateBody,
      }),
    );
    expect(runningError._meta?.[ANSWER_ERROR_META_KEY]).toEqual({
      status: 409,
      code: "ANSWER_IN_PROGRESS",
      taskId: "task_fictional-123",
    });

    const safeTask = safeAnswerErrorMessage(
      new AnswerMcpGatewayError(409, "ANSWER_IN_PROGRESS", {
        taskId: "task_fictional-123",
      }),
    );
    expect(safeTask).toContain("task_fictional-123");

    const maliciousTask = safeAnswerErrorMessage(
      new AnswerMcpGatewayError(409, "ANSWER_IN_PROGRESS", {
        taskId: "task\nprivate gateway body must not cross",
      }),
    );
    expect(maliciousTask).not.toContain(privateBody);
    expect(maliciousTask).not.toContain("task\n");
  });

  it("uses only fixed provider and failed-task messages without suggesting capacity retries", () => {
    for (const [status, code, failure] of [
      [400, "BAD_REQUEST", "provider_unavailable"],
      [409, "CONFLICT", "task_failed"],
    ] as const) {
      const result = answerToolError(
        new AnswerMcpGatewayError(
          status,
          code,
          { error: "Fictional private provider diagnostic" },
          failure,
        ),
      );
      expect(result.isError).toBe(true);
      expect(result.content[0]?.text).toContain(
        failure === "provider_unavailable"
          ? "model provider is unavailable"
          : "failed without releasing",
      );
      expect(result._meta?.[ANSWER_ERROR_META_KEY]).toEqual({ status, code });
      expect(JSON.stringify(result)).not.toContain("Fictional private provider diagnostic");
      expect(JSON.stringify(result)).not.toContain("retry with the same requestId");
      expect(JSON.stringify(result)).not.toContain("Answer capacity");
    }
  });

  it("maps an unavailable task without suggesting an unrelated feature flag", () => {
    const message = safeAnswerErrorMessage(new AnswerMcpGatewayError(404, "NOT_FOUND"));
    expect(message).toContain("task is unavailable");
    expect(message).not.toContain("experimental");
  });

  it("says why a question about a firing was refused, and nothing more", () => {
    expect(safeAnswerErrorMessage(new AnswerMcpGatewayError(404, "FIRING_NOT_FOUND"))).toBe(
      FIRING_ERROR_MESSAGES.FIRING_NOT_FOUND,
    );
    expect(safeAnswerErrorMessage(new AnswerMcpGatewayError(404, "FIRING_TEST"))).toContain(
      "delivery test",
    );
    expect(safeAnswerErrorMessage(new AnswerMcpGatewayError(503, "FIRING_UNAVAILABLE"))).toBe(
      FIRING_ERROR_MESSAGES.FIRING_UNAVAILABLE,
    );
    // A code from anywhere else keeps the status's own sentence.
    expect(safeAnswerErrorMessage(new AnswerMcpGatewayError(404, "toString"))).toContain(
      "task is unavailable",
    );
  });

  it("accepts an opt-in profiling flag on ask_omnesis input", () => {
    const base = { question: "What is fictional?", requestId: "req_fictional" };
    expect(askOmnesisInputSchema.safeParse(base).success).toBe(true);
    expect(askOmnesisInputSchema.safeParse({ ...base, approval: "never" }).data).toMatchObject({
      approval: "never",
    });
    const profiled = askOmnesisInputSchema.safeParse({ ...base, profiling: true });
    expect(profiled.success).toBe(true);
    expect(askOmnesisInputSchema.safeParse({ ...base, profiling: "yes" }).success).toBe(false);
  });

  it("takes a firingId only in the input of a connection that may ask about firings", () => {
    const asked = {
      question: "What landed?",
      requestId: "req_fictional",
      firingId: "sf-fictional",
    };
    expect(askOmnesisInputSchema.safeParse(asked).success).toBe(false);
    expect(askOmnesisFiringInputSchema.safeParse(asked).data).toMatchObject({
      firingId: "sf-fictional",
    });
  });

  it("carries the timing profile in _meta only when one was collected", () => {
    const released = {
      status: "released" as const,
      workflowId: "wf_fictional",
      conversationId: "conv_fictional",
      taskId: "task_fictional",
      releaseId: "release_fictional",
      answer: "Fictional released answer.",
    };
    const plain = answerToolResult(released);
    expect(plain).not.toHaveProperty("_meta");
    expect(plain.structuredContent).toEqual(released);

    const profile = {
      version: 1 as const,
      totalWallMs: 100,
      candidateWallMs: 70,
      reviewWallMs: 20,
      agent: {
        calls: 1,
        firstTtftMs: 10,
        totalWallMs: 60,
        totalInputTokens: 50,
        totalOutputTokens: 9,
        tokensReportedCalls: 1,
        avgTps: 150,
        requests: [
          {
            requestIndex: 1,
            ttftMs: 10,
            wallMs: 60,
            inputTokens: 50,
            outputTokens: 9,
            tps: 150,
          },
        ],
      },
      reviewer: {
        calls: 0,
        firstTtftMs: null,
        totalWallMs: 0,
        totalInputTokens: 0,
        totalOutputTokens: 0,
        tokensReportedCalls: 0,
        avgTps: null,
        requests: [],
        reviews: 0,
      },
      tools: { calls: 0, totalMs: 0, byTool: {} },
      queues: { spans: 0, totalQueueMs: 0, totalExecMs: 0, bySource: {} },
      store: {
        calls: 1,
        totalMs: 5,
        byOp: { beginAnswerTask: { calls: 1, totalMs: 5, avgMs: 5 } },
      },
    };
    const profiled = answerToolResult(released, profile);
    expect(profiled._meta?.[ANSWER_PROFILE_META_KEY]).toEqual(profile);
    // The tools behind an answer that was not released stay in Omnesis.
    for (const refused of [
      {
        status: "denied" as const,
        workflowId: "wf_fictional",
        conversationId: "conv_fictional",
        taskId: "task_fictional",
        reason: "policy_denied" as const,
      },
      {
        status: "approval_required" as const,
        workflowId: "wf_fictional",
        conversationId: "conv_fictional",
        taskId: "task_fictional",
        approvalId: "approval_fictional",
        approvalExpiresAt: 1_800_000_000_000,
      },
    ])
      expect(answerToolResult(refused, profile)._meta).toBeUndefined();
    // The released answer itself is untouched by profiling.
    expect(profiled.structuredContent).toEqual(released);
    expect(profiled.content[0]?.text).toBe("Fictional released answer.");
  });
});

it("tells a caller whose sources changed apart from one without Answer access", () => {
  const changed = safeAnswerErrorMessage(new AnswerMcpGatewayError(403, "ANSWER_ACCESS_CHANGED"));
  expect(changed).toContain("it was not released");
  expect(changed).not.toBe(safeAnswerErrorMessage(new AnswerMcpGatewayError(403, "FORBIDDEN")));
});

it("tells a caller whose sign-in ended how to collect the finished answer", () => {
  const ended = new AnswerMcpGatewayError(500, "INTERNAL_ERROR", null, "sign_in_ended");
  expect(safeAnswerErrorMessage(ended)).toContain("retry with the same requestId");
  expect(safeAnswerErrorMessage(ended)).not.toContain("configured models");
  // Installed integrations retry on exactly this status and code.
  expect(answerToolError(ended)._meta?.[ANSWER_ERROR_META_KEY]).toEqual({
    status: 500,
    code: "INTERNAL_ERROR",
  });
});

describe("MCP approval waiting input", () => {
  it("keeps omitted waiting backward compatible and bounds the tool input", () => {
    expect(answerStatusInputSchema.parse({ taskId: "task-example" }).waitSeconds).toBe(0);
    for (const waitSeconds of [-1, 31, 1.5]) {
      expect(
        answerStatusInputSchema.safeParse({ taskId: "task-example", waitSeconds }).success,
      ).toBe(false);
    }
    expect(
      answerStatusInputSchema.parse({ taskId: "task-example", waitSeconds: 30 }).waitSeconds,
    ).toBe(30);
  });
});
