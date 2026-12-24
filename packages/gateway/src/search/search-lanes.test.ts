// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { getActivePriority, runWithPriority } from "../priority.js";
import { SearchLanes } from "./search-lanes.js";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

/** A search that says when it starts and ends when told to. */
function scripted(lanes: SearchLanes, started: string[]) {
  return (name: string, priority: "user" | "background", signal?: AbortSignal) => {
    const end = Promise.withResolvers<string>();
    const done = runWithPriority(priority, () =>
      lanes.run(() => {
        started.push(name);
        return end.promise;
      }, signal),
    );
    return { done, finish: () => end.resolve(name) };
  };
}

const settle = () => vi.advanceTimersByTimeAsync(0);

test("searches somebody waits for start at once, whatever else runs", async () => {
  const started: string[] = [];
  const search = scripted(new SearchLanes(), started);
  search("brain", "background");
  await settle();
  search("one", "user");
  search("two", "user");
  expect(started).toEqual(["brain", "one", "two"]);
});

test("background searches run one at a time, oldest first, once nobody waits for another", async () => {
  const started: string[] = [];
  const search = scripted(new SearchLanes(), started);
  const user = search("user", "user");
  const first = search("first", "background");
  const second = search("second", "background");
  await settle();
  expect(started).toEqual(["user"]);
  user.finish();
  await settle();
  expect(started).toEqual(["user", "first"]);
  first.finish();
  expect(await first.done).toBe("first");
  await settle();
  expect(started).toEqual(["user", "first", "second"]);
  second.finish();
  expect(await second.done).toBe("second");
});

test("a background search held back too long starts anyway, still one at a time", async () => {
  const started: string[] = [];
  const search = scripted(new SearchLanes(1_000), started);
  search("user", "user");
  const first = search("first", "background");
  search("second", "background");
  await vi.advanceTimersByTimeAsync(999);
  expect(started).toEqual(["user"]);
  await vi.advanceTimersByTimeAsync(1);
  expect(started).toEqual(["user", "first"]);
  first.finish();
  await settle();
  expect(started).toEqual(["user", "first", "second"]);
});

test("a caller that gives up while held back leaves the queue", async () => {
  const started: string[] = [];
  const search = scripted(new SearchLanes(), started);
  const user = search("user", "user");
  const controller = new AbortController();
  const gone = search("gone", "background", controller.signal);
  search("next", "background");
  controller.abort(new Error("given up"));
  await expect(gone.done).rejects.toThrow("given up");
  user.finish();
  await settle();
  expect(started).toEqual(["user", "next"]);
});

test("a search that fails gives its turn up", async () => {
  const lanes = new SearchLanes();
  const fail = (priority: "user" | "background") =>
    runWithPriority(priority, () => lanes.run(() => Promise.reject(new Error("failed"))));
  await expect(fail("user")).rejects.toThrow("failed");
  await expect(fail("background")).rejects.toThrow("failed");
  await expect(runWithPriority("background", () => lanes.run(async () => "ok"))).resolves.toBe(
    "ok",
  );
});

test("work with no priority counts as somebody waiting, and its reads are user reads", async () => {
  const release = vi.fn();
  const hold = vi.fn(() => ({ release }));
  const lanes = new SearchLanes();
  lanes.setBackgroundHold(hold);
  expect(await lanes.run(async () => getActivePriority())).toBe("user");
  expect(hold).toHaveBeenCalledTimes(1);
  expect(release).toHaveBeenCalledTimes(1);
  const background = runWithPriority("background", () =>
    lanes.run(async () => getActivePriority()),
  );
  expect(await background).toBe("background");
  expect(hold).toHaveBeenCalledTimes(1);
});
