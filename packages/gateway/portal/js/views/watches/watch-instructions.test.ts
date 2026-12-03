// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath
//
// What a connection's watch's instructions say on the portal. All fixture data is invented.

import { describe, expect, test } from "vitest";

import {
  watchInstructionsSaySomething,
  watchPreferText,
  // @ts-expect-error — portal is plain JS without sibling declarations.
} from "./watch-instructions.js";

describe("a watch's instructions", () => {
  test("names each start a woken run may ask for, and nothing for an unknown one", () => {
    expect(watchPreferText("same_conversation")).toBe("Continue the conversation that made the watch");
    expect(watchPreferText("fresh_run")).toBe("Start a fresh run");
    expect(watchPreferText(null)).toBeNull();
    expect(watchPreferText("whenever")).toBeNull();
  });

  test("says something when either half is set", () => {
    expect(watchInstructionsSaySomething({ instructions: "Post a summary.", prefer: null })).toBe(true);
    expect(watchInstructionsSaySomething({ instructions: null, prefer: "fresh_run" })).toBe(true);
    expect(watchInstructionsSaySomething({ instructions: null, prefer: null })).toBe(false);
    expect(watchInstructionsSaySomething(undefined)).toBe(false);
  });
});
