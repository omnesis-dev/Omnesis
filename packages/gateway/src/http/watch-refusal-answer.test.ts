// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, it, vi } from "vitest";
import { unrestrictedInternalAuthorization } from "../access/corpus-authorization.js";
import { watchRefusalAnswerProjection } from "./watch-refusal-answer.js";
import type { AnswerService } from "../privacy/answer-service.js";

const candidate = {
  watchId: "watch-fictional",
  requestId: "request-fictional",
  condition: "A planning memo arrives.",
  candidate: "This request requires a field the source does not publish.",
};

describe("connection watch refusal explanations", () => {
  it("never projects whole-corpus compiler prose for a source-restricted grant", () => {
    const service = { answerCandidate: vi.fn() } as unknown as AnswerService;
    expect(
      watchRefusalAnswerProjection({
        service,
        ownerId: "owner-fictional",
        authorization: { ...unrestrictedInternalAuthorization("answer"), restricted: true },
      }),
    ).toBeNull();
    expect(service.answerCandidate).not.toHaveBeenCalled();
  });

  it("prepares an audited candidate without egress and only releases its reviewed projection when read", async () => {
    const response = {
      status: "released_with_reductions",
      taskId: "task-fictional",
      answer: "The source does not publish the requested field.",
      releaseId: "release-fictional",
    };
    const answerCandidate = vi.fn().mockResolvedValue(response);
    const recordEgress = vi.fn().mockResolvedValue({ response });
    const service = {
      answerCandidate,
      getResponse: vi.fn().mockResolvedValue(response),
      recordEgress,
    } as unknown as AnswerService;
    const projection = watchRefusalAnswerProjection({
      service,
      ownerId: "owner-fictional",
      authorization: unrestrictedInternalAuthorization("answer"),
    })!;
    expect(await projection.prepareRefusalAnswer(candidate)).toBe(response.taskId);
    expect(recordEgress).not.toHaveBeenCalled();
    expect(answerCandidate).toHaveBeenCalledWith(
      expect.objectContaining({ ownerId: "owner-fictional", approvalMode: "never" }),
      { answer: candidate.candidate, citations: [] },
    );
    expect(await projection.readRefusalAnswer(response.taskId)).toBe(response.answer);
    expect(recordEgress).toHaveBeenCalledWith(response.taskId, "owner-fictional", "/mcp", {});
  });

  it("withholds a denied or no-longer-authorized explanation", async () => {
    const response = { status: "denied", taskId: "task-fictional" };
    const service = {
      getResponse: vi.fn().mockResolvedValue(response),
      recordEgress: vi.fn().mockResolvedValue({ response }),
    } as unknown as AnswerService;
    const projection = watchRefusalAnswerProjection({
      service,
      ownerId: "owner-fictional",
      authorization: unrestrictedInternalAuthorization("answer"),
    })!;
    expect(await projection.readRefusalAnswer(response.taskId)).toBeNull();
  });
});
