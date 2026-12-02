// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, it } from "vitest";
import { createWatchInputSchema } from "./watch-tools.js";

const base = { condition: "A fictional invoice arrives.", requestId: "request-0001" };

describe("create_watch's target", () => {
  it("is optional, and names the agent host's thread", () => {
    expect(createWatchInputSchema.parse(base)).not.toHaveProperty("target");
    expect(
      createWatchInputSchema.parse({ ...base, target: { thread: "thread-42" } }).target,
    ).toEqual({ thread: "thread-42" });
  });

  it("refuses a blank or overlong thread, and anything else in the target", () => {
    for (const target of [
      { thread: "" },
      { thread: "   " },
      { thread: "t".repeat(201) },
      { thread: "thread-42", agent: "instance:planner" },
      {},
    ]) {
      expect(
        createWatchInputSchema.safeParse({ ...base, target }).success,
        JSON.stringify(target),
      ).toBe(false);
    }
  });
});
