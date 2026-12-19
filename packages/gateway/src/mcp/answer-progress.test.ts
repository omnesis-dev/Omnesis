// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ANSWER_PROGRESS_REPEAT_MS, answerProgress } from "./answer-progress.js";
import type { AnswerProgressContext } from "./answer-progress.js";

function call(meta?: Record<string, unknown>) {
  const notify = vi.fn<AnswerProgressContext["mcpReq"]["notify"]>(async () => undefined);
  return { notify, progress: answerProgress({ mcpReq: { _meta: meta, notify } }) };
}

describe("answerProgress", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it("sends nothing to a client that did not ask for progress", () => {
    const { notify, progress } = call({});
    progress.onStage("searching");
    vi.advanceTimersByTime(ANSWER_PROGRESS_REPEAT_MS);
    progress.stop();
    expect(notify).not.toHaveBeenCalled();
  });

  it("reports each change of stage once, with a rising count and a fixed phrase", () => {
    // Zero is a valid token.
    const { notify, progress } = call({ progressToken: 0 });
    for (const stage of [
      "searching",
      "searching",
      "reading",
      "writing",
      "reviewing",
      "awaiting_approval",
    ] as const)
      progress.onStage(stage);
    progress.stop();
    expect(notify.mock.calls.map(([notification]) => notification.params)).toEqual([
      { progressToken: 0, progress: 1, message: "Searching your data" },
      { progressToken: 0, progress: 2, message: "Reading documents" },
      { progressToken: 0, progress: 3, message: "Writing the answer" },
      { progressToken: 0, progress: 4, message: "Checking your privacy policy" },
      { progressToken: 0, progress: 5, message: "Waiting for your approval in Omnesis" },
    ]);
  });

  it("repeats a long stage, and sends nothing once stopped", () => {
    const { notify, progress } = call({ progressToken: "fictional" });
    progress.onStage("searching");
    vi.advanceTimersByTime(ANSWER_PROGRESS_REPEAT_MS * 2);
    expect(notify.mock.calls.map(([notification]) => notification.params.progress)).toEqual([
      1, 2, 3,
    ]);
    progress.stop();
    progress.onStage("reviewing");
    vi.advanceTimersByTime(ANSWER_PROGRESS_REPEAT_MS * 2);
    expect(notify).toHaveBeenCalledTimes(3);
  });

  it("survives a notification that cannot be sent", async () => {
    const { notify, progress } = call({ progressToken: "fictional" });
    notify.mockRejectedValue(new Error("The client is gone."));
    progress.onStage("searching");
    await vi.advanceTimersByTimeAsync(ANSWER_PROGRESS_REPEAT_MS);
    expect(notify).toHaveBeenCalledTimes(2);
    progress.stop();
  });
});
