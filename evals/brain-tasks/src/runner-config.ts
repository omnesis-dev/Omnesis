// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Pure configuration and argument parsing for the OpenEnv / Harbor Brain task
 * runner (`npm run brain:task-run` and the container entrypoint).
 *
 * Fail-closed by contract:
 *  - refuses to start without an explicit model URL AND model id;
 *  - never reads `~/.config/omnesis/omnesis.json` or falls back to any hosted
 *    or pre-configured model;
 *  - keeps auxiliary roles (`decision`, `entailment-verifier`) on their own
 *    optional endpoints or local loopback stubs — never on the training proxy.
 */

import { brainTaskById } from "./tasks.js";

export interface AuxiliaryEndpointConfig {
  url: string;
  model: string;
  apiKey?: string;
}

export interface BrainTaskRunnerConfig {
  taskId: string;
  modelUrl: string;
  modelId: string;
  apiKey?: string;
  disableThinking: boolean;
  maxOutputTokens?: number;
  contextWindowTokens?: number;
  rolloutId?: string;
  /** Harbor reward output directory (`reward.txt` + `reward.json`). */
  rewardDir: string;
  /** Optional separate endpoint for the tool-less `decision` role (off the training proxy). */
  decisionEndpoint?: AuxiliaryEndpointConfig;
  /** Optional separate endpoint for the tool-less `entailment-verifier` role (off the training proxy). */
  verifierEndpoint?: AuxiliaryEndpointConfig;
  /** Settle timeout per stimulus step in milliseconds. */
  settleTimeoutMs: number;
}

const USAGE =
  "usage: brain:task-run --task <id> --url <base> --model <id> " +
  "[--reward-dir <dir>] [--disable-thinking] [--max-output-tokens <n>] " +
  "[--context-window <n>] [--rollout-id <id>] [--settle-timeout-ms <ms>]";

function parseHttpUrl(raw: string, label: string): string {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error(`${label} must be a valid http(s) URL, got "${raw}"`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`${label} must use http or https, got "${raw}"`);
  }
  return raw;
}

function parsePositiveInt(raw: string, label: string): number {
  const n = Number.parseInt(raw, 10);
  if (!Number.isSafeInteger(n) || n <= 0) {
    throw new Error(`${label} must be a positive integer, got "${raw}"`);
  }
  return n;
}

function parseAuxiliaryEndpoint(
  url: string | undefined,
  model: string | undefined,
  apiKey: string | undefined,
  prefix: string,
): AuxiliaryEndpointConfig | undefined {
  if (!url && !model) return undefined;
  if (!url || !model) {
    throw new Error(`${prefix}_URL and ${prefix}_MODEL must be set together`);
  }
  return {
    url: parseHttpUrl(url, `${prefix}_URL`),
    model,
    ...(apiKey ? { apiKey } : {}),
  };
}

/**
 * Resolve runner configuration from CLI flags + environment variables.
 * CLI flags take precedence over environment variables.
 */
export function resolveBrainTaskRunnerConfig(
  argv: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
): BrainTaskRunnerConfig {
  let taskId = env.OMNESIS_TASK_ID?.trim() || "";
  let modelUrl = env.OMNESIS_TASK_MODEL_URL?.trim() || "";
  let modelId = env.OMNESIS_TASK_MODEL_ID?.trim() || "";
  let disableThinking =
    env.OMNESIS_TASK_DISABLE_THINKING === "1" || env.OMNESIS_TASK_DISABLE_THINKING === "true";
  let maxOutputTokens = env.OMNESIS_TASK_MAX_OUTPUT_TOKENS
    ? parsePositiveInt(env.OMNESIS_TASK_MAX_OUTPUT_TOKENS, "OMNESIS_TASK_MAX_OUTPUT_TOKENS")
    : undefined;
  let contextWindowTokens = env.OMNESIS_TASK_CONTEXT_WINDOW
    ? parsePositiveInt(env.OMNESIS_TASK_CONTEXT_WINDOW, "OMNESIS_TASK_CONTEXT_WINDOW")
    : undefined;
  let rolloutId = env.OMNESIS_ROLLOUT_ID?.trim() || undefined;
  let rewardDir = env.OMNESIS_TASK_REWARD_DIR?.trim() || "/logs/verifier";
  let settleTimeoutMs = env.OMNESIS_TASK_SETTLE_TIMEOUT_MS
    ? parsePositiveInt(env.OMNESIS_TASK_SETTLE_TIMEOUT_MS, "OMNESIS_TASK_SETTLE_TIMEOUT_MS")
    : 300_000;

  const take = (i: number, flag: string): string => {
    const value = argv[i + 1];
    if (value === undefined) throw new Error(`${flag} requires a value (${USAGE})`);
    return value;
  };

  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    switch (flag) {
      case "--task":
        taskId = take(i, flag);
        i += 1;
        break;
      case "--url":
        modelUrl = take(i, flag);
        i += 1;
        break;
      case "--model":
        modelId = take(i, flag);
        i += 1;
        break;
      case "--reward-dir":
        rewardDir = take(i, flag);
        i += 1;
        break;
      case "--disable-thinking":
        disableThinking = true;
        break;
      case "--max-output-tokens":
        maxOutputTokens = parsePositiveInt(take(i, flag), flag);
        i += 1;
        break;
      case "--context-window":
        contextWindowTokens = parsePositiveInt(take(i, flag), flag);
        i += 1;
        break;
      case "--rollout-id":
        rolloutId = take(i, flag);
        i += 1;
        break;
      case "--settle-timeout-ms":
        settleTimeoutMs = parsePositiveInt(take(i, flag), flag);
        i += 1;
        break;
      default:
        throw new Error(`unknown argument: ${flag} (${USAGE})`);
    }
  }

  if (!taskId) {
    throw new Error(`missing task id: pass --task <id> or set OMNESIS_TASK_ID (${USAGE})`);
  }
  // Validate task existence before booting anything.
  brainTaskById(taskId);

  if (!modelUrl) {
    throw new Error(
      `refusing to start without an explicit model URL: pass --url <base> or set OMNESIS_TASK_MODEL_URL (${USAGE})`,
    );
  }
  modelUrl = parseHttpUrl(modelUrl, "OMNESIS_TASK_MODEL_URL");

  if (!modelId) {
    throw new Error(
      `refusing to start without an explicit model id: pass --model <id> or set OMNESIS_TASK_MODEL_ID (${USAGE})`,
    );
  }

  const apiKey = env.OMNESIS_TASK_MODEL_API_KEY?.trim() || undefined;
  const decisionEndpoint = parseAuxiliaryEndpoint(
    env.OMNESIS_TASK_DECISION_URL?.trim(),
    env.OMNESIS_TASK_DECISION_MODEL?.trim(),
    env.OMNESIS_TASK_DECISION_API_KEY?.trim(),
    "OMNESIS_TASK_DECISION",
  );
  const verifierEndpoint = parseAuxiliaryEndpoint(
    env.OMNESIS_TASK_VERIFIER_URL?.trim(),
    env.OMNESIS_TASK_VERIFIER_MODEL?.trim(),
    env.OMNESIS_TASK_VERIFIER_API_KEY?.trim(),
    "OMNESIS_TASK_VERIFIER",
  );

  return {
    taskId,
    modelUrl,
    modelId,
    ...(apiKey ? { apiKey } : {}),
    disableThinking,
    ...(maxOutputTokens !== undefined ? { maxOutputTokens } : {}),
    ...(contextWindowTokens !== undefined ? { contextWindowTokens } : {}),
    ...(rolloutId ? { rolloutId } : {}),
    rewardDir,
    ...(decisionEndpoint ? { decisionEndpoint } : {}),
    ...(verifierEndpoint ? { verifierEndpoint } : {}),
    settleTimeoutMs,
  };
}
