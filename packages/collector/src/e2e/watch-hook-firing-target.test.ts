// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, test } from "vitest";
import { taskFiringTarget } from "./watch-hook-firing-target.js";

describe("the scripted hook firing target", () => {
  test("a second eligible firing cannot replace the selected firing after an interleaved read", async () => {
    const first = Promise.withResolvers<boolean>();
    const second = Promise.withResolvers<boolean>();
    const target = taskFiringTarget((id) => (id === "first" ? first.promise : second.promise));
    const pendingFirst = target.matches('firingId "first"');
    const pendingSecond = target.matches('firingId "second"');
    first.resolve(true);
    expect(await pendingFirst).toBe(true);
    expect(target.firingId).toBe("first");
    second.resolve(true);
    expect(await pendingSecond).toBe(false);
    expect(target.firingId).toBe("first");
    expect(await target.matches('firingId "first"')).toBe(true);
    expect(await target.matches('firingId "second"')).toBe(false);
  });

  test("test messages and ineligible firings cannot claim the script", async () => {
    const seen: string[] = [];
    const target = taskFiringTarget(async (id) => {
      seen.push(id);
      return id === "eligible";
    });
    expect(await target.matches("This is a test message")).toBe(false);
    expect(await target.matches('firingId "old"')).toBe(false);
    expect(target.firingId).toBeUndefined();
    expect(await target.matches('firingId "eligible"')).toBe(true);
    expect(target.firingId).toBe("eligible");
    expect(seen).toEqual(["old", "eligible"]);
  });

  test("an earlier pending read cannot replace a later request that was accepted first", async () => {
    const held = Promise.withResolvers<boolean>();
    const target = taskFiringTarget(async (id) => (id === "held" ? held.promise : true));
    const pending = target.matches('firingId "held"');
    expect(await target.matches('firingId "accepted"')).toBe(true);
    held.resolve(true);
    expect(await pending).toBe(false);
    expect(target.firingId).toBe("accepted");
  });
});
