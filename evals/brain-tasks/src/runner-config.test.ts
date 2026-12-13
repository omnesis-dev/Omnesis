// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, test } from "vitest";
import { resolveBrainTaskRunnerConfig } from "./runner-config.js";

describe("resolveBrainTaskRunnerConfig", () => {
  test("refuses to start without an explicit model URL or model id", () => {
    expect(() => resolveBrainTaskRunnerConfig(["--task", "invoice-extract"], {})).toThrow(
      /refusing to start without an explicit model URL/,
    );
    expect(() =>
      resolveBrainTaskRunnerConfig(
        ["--task", "invoice-extract", "--url", "http://127.0.0.1:8080/v1"],
        {},
      ),
    ).toThrow(/refusing to start without an explicit model id/);
    expect(() =>
      resolveBrainTaskRunnerConfig(
        ["--task", "invoice-extract", "--url", "ftp://127.0.0.1/v1", "--model", "m"],
        {},
      ),
    ).toThrow(/http or https/);
    expect(() =>
      resolveBrainTaskRunnerConfig(
        ["--task", "unknown-task", "--url", "http://127.0.0.1:8080/v1", "--model", "m"],
        {},
      ),
    ).toThrow(/unknown brain task/);
  });

  test("resolves env and CLI flags with CLI taking precedence", () => {
    const cfg = resolveBrainTaskRunnerConfig(
      [
        "--task",
        "invoice-resolve",
        "--disable-thinking",
        "--max-output-tokens",
        "2048",
        "--context-window",
        "32768",
        "--rollout-id",
        "roll-42",
        "--reward-dir",
        "/tmp/rewards",
      ],
      {
        OMNESIS_TASK_ID: "invoice-extract",
        OMNESIS_TASK_MODEL_URL: "http://127.0.0.1:8080/v1",
        OMNESIS_TASK_MODEL_ID: "qwen3-8b",
        OMNESIS_TASK_MODEL_API_KEY: "secret-key",
        OMNESIS_TASK_DECISION_URL: "http://127.0.0.1:11434/v1",
        OMNESIS_TASK_DECISION_MODEL: "kev:4b",
        OMNESIS_TASK_VERIFIER_URL: "http://127.0.0.1:11434/v1",
        OMNESIS_TASK_VERIFIER_MODEL: "kev:4b",
      },
    );
    expect(cfg).toEqual({
      taskId: "invoice-resolve",
      modelUrl: "http://127.0.0.1:8080/v1",
      modelId: "qwen3-8b",
      apiKey: "secret-key",
      disableThinking: true,
      maxOutputTokens: 2048,
      contextWindowTokens: 32768,
      rolloutId: "roll-42",
      rewardDir: "/tmp/rewards",
      decisionEndpoint: { url: "http://127.0.0.1:11434/v1", model: "kev:4b" },
      verifierEndpoint: { url: "http://127.0.0.1:11434/v1", model: "kev:4b" },
      settleTimeoutMs: 300_000,
    });
  });

  test("rejects partial auxiliary endpoint env vars", () => {
    expect(() =>
      resolveBrainTaskRunnerConfig(
        ["--task", "invoice-extract", "--url", "http://127.0.0.1:8080/v1", "--model", "m"],
        { OMNESIS_TASK_DECISION_URL: "http://127.0.0.1:11434/v1" },
      ),
    ).toThrow(/OMNESIS_TASK_DECISION_URL and OMNESIS_TASK_DECISION_MODEL/);
  });
});
