// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { assertNever } from "@omnesis/core";
import type { AnswerStage } from "../privacy/answer-stage.js";

/**
 * How often the current stage is repeated. Clients end a call that stays
 * silent for minutes, and one stage can last that long.
 */
export const ANSWER_PROGRESS_REPEAT_MS = 30_000;

/** The part of an MCP tool call's context progress needs. */
export interface AnswerProgressContext {
  mcpReq: {
    _meta?: Readonly<Record<string, unknown>> | undefined;
    notify(notification: {
      method: "notifications/progress";
      params: { progressToken: string | number; progress: number; message: string };
    }): Promise<void>;
  };
}

export interface AnswerProgress {
  onStage(stage: AnswerStage): void;
  /** No progress may follow a call's result: call this before returning it. */
  stop(): void;
}

/**
 * Reports an Answer call's stages to a client that asked for progress, as MCP
 * progress notifications. `progress` only counts the messages, since how long
 * an answer takes is not known. A client that sent no progress token gets
 * nothing, and a notification that cannot be sent never fails the call.
 */
export function answerProgress(context: AnswerProgressContext): AnswerProgress {
  const token = context.mcpReq._meta?.progressToken;
  if (typeof token !== "string" && typeof token !== "number") {
    return { onStage: () => undefined, stop: () => undefined };
  }
  let current: AnswerStage | undefined;
  let sent = 0;
  let stopped = false;
  let repeat: ReturnType<typeof setInterval> | undefined;
  const send = (stage: AnswerStage): void => {
    sent += 1;
    context.mcpReq
      .notify({
        method: "notifications/progress",
        params: { progressToken: token, progress: sent, message: answerStageMessage(stage) },
      })
      .catch(() => undefined);
  };
  return {
    onStage(stage) {
      if (stopped || stage === current) return;
      current = stage;
      send(stage);
      clearInterval(repeat);
      repeat = setInterval(() => send(stage), ANSWER_PROGRESS_REPEAT_MS);
      repeat.unref();
    },
    stop() {
      stopped = true;
      clearInterval(repeat);
    },
  };
}

function answerStageMessage(stage: AnswerStage): string {
  switch (stage) {
    case "searching":
      return "Searching your data";
    case "reading":
      return "Reading documents";
    case "writing":
      return "Writing the answer";
    case "reviewing":
      return "Checking your privacy policy";
    case "awaiting_approval":
      return "Waiting for your approval in Omnesis";
    default:
      return assertNever(stage);
  }
}
