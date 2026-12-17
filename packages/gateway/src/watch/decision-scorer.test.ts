// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { decisionFingerprint, type DecisionCapability, type DecisionResult } from "@omnesis/core";
import { describe, expect, it, vi } from "vitest";
import { DecisionService } from "../inference/decision/decision-service.js";
import { ReplayDecision } from "../inference/decision/replay-decision.js";
import { createDecisionScorer, decisionReadiness } from "./decision-scorer.js";
import { LiveJudge } from "./judge.js";
import type { JudgeRequest } from "@omnesis/watch";

const request: JudgeRequest = {
  watch: "watch-1",
  nodeId: "classification",
  key: "group-1",
  proposition: "Which type of event is this?",
  documentIds: ["doc-1"],
  evidence: { subject: "The event starts at 16:00 instead." },
  decision: {
    labels: ["schedule_change", "other"],
    mode: "enforce",
    fireWhen: "schedule_change >= 0.8",
  },
};
const distribution = { schedule_change: 0.9, other: 0.1 };
function answer(probabilities?: Record<string, number>): DecisionResult {
  return {
    model: "scripted-model",
    inputTokens: 17,
    answers: { classification: { type: "choice", choice: "schedule_change", probabilities } },
  };
}

describe("Watch decision adapter", () => {
  it("sends just the supplied evidence to one choice question and replays that exact call", async () => {
    const decide = vi.fn<DecisionCapability["decide"]>().mockResolvedValue(answer(distribution));
    const record = vi.fn().mockResolvedValue(undefined);
    let model: DecisionCapability | null = { modelId: "fixture", decide, dispose() {} };
    const score = createDecisionScorer(() => model, record);
    const completer = vi.fn(() => null);
    const enrichEvidence = vi.fn(async () => ({ excerpt: "private" }));
    const judge = new LiveJudge({ completer, enrichEvidence, scoreDecision: score });
    expect(await judge.judge(request)).toEqual({ fired: true, output: distribution });
    expect(completer).not.toHaveBeenCalled();
    expect(enrichEvidence).not.toHaveBeenCalled();
    expect(decide).toHaveBeenCalledOnce();
    const [input, options] = decide.mock.calls[0]!;
    expect(options?.signal).toBeInstanceOf(AbortSignal);
    expect(input).toEqual({
      state: request.evidence,
      questions: {
        classification: {
          type: "choice",
          instructions: expect.stringContaining(request.proposition),
          criteria: { schedule_change: "schedule change", other: "other" },
        },
      },
    });
    expect(record).toHaveBeenCalledWith("scripted-model", 17);
    const fp = decisionFingerprint(input);
    model = new ReplayDecision(
      new Map([[fp, { fp, request: input, response: answer(distribution) }]]),
    );
    expect(await score(request)).toEqual(distribution);
    expect(record).toHaveBeenCalledWith("replay:scripted-model", 17);
    model = null;
    expect(await score(request)).toBeUndefined();
    expect((await judge.judge(request)).unanswered?.failure).toBe("provider");
    expect(judge.spent().calls).toBe(1);
  });

  it("keeps the final call available for an independent judgement", async () => {
    const score = vi.fn(async () => distribution);
    const judge = new LiveJudge({
      completer: () => null,
      scoreDecision: score,
      budget: { dailyCap: 10, perWatchDailyCap: 1 },
    });
    const shadow = await judge.judge({
      ...request,
      decision: { ...request.decision!, mode: "shadow" },
    });
    expect(shadow.unanswered).toBeDefined();
    expect(score).not.toHaveBeenCalled();
    expect(judge.spent().calls).toBe(0);
    expect((await judge.judge(request)).output).toEqual(distribution);
    expect(judge.spent().calls).toBe(1);
  });

  it("consults the live role again when switching to an off-host assignment without consent", async () => {
    let enabled = true;
    const fetchFn = vi
      .fn<typeof fetch>()
      .mockImplementation(async () => Response.json(answer(distribution)));
    const service = new DecisionService({
      resolveAssignment: () => ({
        role: "decision",
        kind: "typesafe",
        model: "test",
        selfHosted: true,
        onHost: enabled,
        hasApiKey: false,
        url: enabled
          ? "http://127.0.0.1:17987/v1/systemone"
          : "https://model.example.org/v1/systemone",
        available: enabled,
        allowRemoteInference: false,
      }),
      readTypeSafeApiKey: () => null,
      fetchFn,
    });
    const score = createDecisionScorer(
      () => service.get(),
      async () => {},
    );
    expect(await score(request)).toEqual(distribution);
    enabled = false;
    expect(await score(request)).toBeUndefined();
    expect(fetchFn).toHaveBeenCalledOnce();
  });

  it.each<Record<string, number> | undefined>([
    undefined,
    { schedule_change: 1 },
    { schedule_change: 0.9, other: 0.1, extra: 0 },
    { schedule_change: 0.5, other: 0.1 },
    { schedule_change: -0.1, other: 1.1 },
    { schedule_change: NaN, other: 0 },
    { schedule_change: 0.1, other: 0.9 },
  ])(
    "records billed malformed responses without inventing missing scores (%j)",
    async (probabilities) => {
      const record = vi.fn().mockResolvedValue(undefined);
      const score = createDecisionScorer(
        () => ({ modelId: "fixture", decide: async () => answer(probabilities), dispose() {} }),
        record,
      );
      expect(await score(request)).toBeNull();
      expect(record).toHaveBeenCalledWith("scripted-model", 17);
    },
  );

  it("exposes a provider failure as unanswered without exposing evidence", async () => {
    const score = createDecisionScorer(
      () => ({
        modelId: "fixture",
        decide: async () => {
          throw new Error("private text");
        },
        dispose() {},
      }),
      async () => {},
    );
    const judge = new LiveJudge({ completer: () => null, scoreDecision: score });
    const judgement = await judge.judge(request);
    expect(judgement.unanswered?.failure).toBe("provider");
    expect(JSON.stringify(judgement)).not.toContain("private text");
  });

  it("checks assignment readiness without loading a provider", () => {
    expect(decisionReadiness({ role: "decision", kind: "disabled" }).loadable).toBe(false);
    expect(decisionReadiness({ role: "decision", kind: "replay" }).loadable).toBe(false);
    expect(decisionReadiness({ role: "decision", kind: "replay" }, "fixtures.jsonl").loadable).toBe(
      true,
    );
    expect(
      decisionReadiness({
        role: "decision",
        kind: "local",
        available: false,
        catalogId: "example",
        modelPath: "example.gguf",
        reason: "Missing model",
      }),
    ).toEqual({ loadable: false, reason: "Missing model" });
  });
});
