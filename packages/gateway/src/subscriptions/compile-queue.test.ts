// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, it } from "vitest";
import { CompileQueue, type CompileQueueChange, type CompileSlot } from "./compile-queue.js";

function released(slot: CompileSlot): () => void {
  if ("withdrawn" in slot) throw new Error("expected a slot");
  return slot.release;
}

describe("how many compiles run at once", () => {
  it("runs a few per connection and in total, and starts the rest in the order asked", async () => {
    const changes: CompileQueueChange[] = [];
    const queue = new CompileQueue({ perConnection: 2, total: 3 }, (change) =>
      changes.push(change),
    );
    const a1 = released(await queue.acquire("a1", "a"));
    released(await queue.acquire("a2", "a"));
    const a3 = queue.acquire("a3", "a");
    const a4 = queue.acquire("a4", "a");
    expect(queue.ahead("a3")).toBe(0);
    expect(queue.ahead("a4")).toBe(1);
    expect(queue.runningCount).toBe(2);
    // Another connection is not held back by the first one's share.
    released(await queue.acquire("b1", "b"));
    expect(queue.runningCount).toBe(3);
    expect(queue.ahead("a3")).toBe(0);

    a1();
    a1();
    const third = released(await a3);
    expect(queue.ahead("a4")).toBe(0);
    expect(queue.ahead("a3")).toBeNull();
    expect(changes.at(-1)).toEqual({ waiting: new Map([["a4", 0]]), started: ["a3"] });
    third();
    released(await a4);
    expect(queue.ahead("a4")).toBeNull();
  });

  it("removes a waiting request withdrawn before its turn, and moves the rest up", async () => {
    const queue = new CompileQueue({ perConnection: 1, total: 1 });
    const running = released(await queue.acquire("first", "a"));
    const unwanted = queue.acquire("unwanted", "a");
    const next = queue.acquire("next", "a");
    expect(queue.withdraw("unwanted")).toBe(true);
    expect(await unwanted).toEqual({ withdrawn: true });
    expect(queue.ahead("next")).toBe(0);
    // A running request is not waiting, and is not withdrawn this way.
    expect(queue.withdraw("first")).toBe(false);
    running();
    released(await next);
  });
});
