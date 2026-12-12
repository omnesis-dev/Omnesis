// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { AnswerTaskInProgressError } from "../privacy/answer-service.js";
import type { AnswerRequest, AnswerService } from "../privacy/answer-service.js";
import type { AnswerMcpSubmission } from "./answer-server.js";

/** MCP waits in 30-second windows; generation remains durable between calls. */
export async function waitForAnswerSubmission(
  service: Pick<AnswerService, "answerWithProfile">,
  request: AnswerRequest,
  waitSeconds = 30,
): Promise<AnswerMcpSubmission> {
  let receipt!: (taskId: string) => void;
  const started = new Promise<string>((resolve) => {
    receipt = resolve;
  });
  const generation = service.answerWithProfile({ ...request, onTaskStarted: receipt });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, waitSeconds * 1_000);
  });
  try {
    return await Promise.race([
      generation,
      Promise.all([started, deadline]).then(([taskId]) => ({
        response: { status: "pending" as const, taskId },
        profile: null,
      })),
    ]);
  } catch (error) {
    if (error instanceof AnswerTaskInProgressError) {
      return { response: { status: "pending", taskId: error.taskId }, profile: null };
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}
