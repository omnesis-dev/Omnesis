// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { StorageResumeSync } from "./resume-sync.js";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

const DELAY = 3_000;

function setup(ids: string[]) {
  const refused = new Set(ids);
  const calls: string[] = [];
  const ends = new Map<string, () => void>();
  const state = { canGrow: true };
  const resume = new StorageResumeSync({
    canGrow: () => state.canGrow,
    refusedSources: () => [...refused],
    syncNow: (id) => {
      calls.push(id);
      return new Promise<void>((resolve) => ends.set(id, resolve));
    },
  });
  /** End a sync, successfully unless the source stays refused. */
  const end = async (id: string, stillRefused = false) => {
    if (!stillRefused) refused.delete(id);
    ends.get(id)!();
    await vi.advanceTimersByTimeAsync(0);
  };
  return { resume, refused, calls, state, end };
}

test("syncs a few sources at a time until every refused one was tried", async () => {
  const f = setup(["a:1", "b:1", "c:1", "d:1", "e:1"]);
  f.resume.kick();
  f.resume.kick();
  expect(f.calls).toEqual([]);
  await vi.advanceTimersByTimeAsync(DELAY);
  expect(f.calls).toEqual(["a:1", "b:1", "c:1"]);
  await f.end("b:1");
  expect(f.calls).toEqual(["a:1", "b:1", "c:1", "d:1"]);
  for (const id of ["a:1", "c:1", "d:1", "e:1"]) await f.end(id);
  expect(f.calls).toEqual(["a:1", "b:1", "c:1", "d:1", "e:1"]);
});

test("asks for nothing when nothing was refused", async () => {
  const f = setup([]);
  f.resume.kick();
  await vi.advanceTimersByTimeAsync(DELAY);
  expect(f.calls).toEqual([]);
});

test("tries a source once per recovery, and again after the next pause", async () => {
  const f = setup(["a:1"]);
  f.resume.kick();
  await vi.advanceTimersByTimeAsync(DELAY);
  await f.end("a:1", true);
  f.resume.kick();
  await vi.advanceTimersByTimeAsync(DELAY);
  expect(f.calls).toEqual(["a:1"]);

  f.resume.growthPaused();
  f.resume.kick();
  await vi.advanceTimersByTimeAsync(DELAY);
  expect(f.calls).toEqual(["a:1", "a:1"]);
});

test("a new pause stops the sources not started yet; the next recovery takes them", async () => {
  const f = setup(["a:1", "b:1", "c:1", "d:1"]);
  f.resume.kick();
  await vi.advanceTimersByTimeAsync(DELAY);
  f.state.canGrow = false;
  f.resume.growthPaused();
  for (const id of ["a:1", "b:1", "c:1"]) await f.end(id);
  expect(f.calls).toEqual(["a:1", "b:1", "c:1"]);

  f.state.canGrow = true;
  f.resume.kick();
  await vi.advanceTimersByTimeAsync(DELAY);
  expect(f.calls).toEqual(["a:1", "b:1", "c:1", "d:1"]);
});

test("a source that synced by itself while waiting is left alone, a late refusal is taken", async () => {
  const f = setup(["a:1", "b:1", "c:1", "d:1"]);
  f.resume.kick();
  await vi.advanceTimersByTimeAsync(DELAY);
  f.refused.delete("d:1");
  f.refused.add("e:1");
  await f.end("a:1");
  expect(f.calls).toEqual(["a:1", "b:1", "c:1", "e:1"]);
});

test("a sync that cannot be asked for does not stop the others", async () => {
  const syncNow = vi.fn(async (id: string) => {
    if (id === "a:1") throw new Error("unknown source");
  });
  const resume = new StorageResumeSync({
    canGrow: () => true,
    refusedSources: () => ["a:1", "b:1", "c:1", "d:1"],
    syncNow,
  });
  resume.kick();
  await vi.advanceTimersByTimeAsync(DELAY);
  expect(syncNow.mock.calls.map(([id]) => id)).toEqual(["a:1", "b:1", "c:1", "d:1"]);
});

test("nothing starts after disposal", async () => {
  const f = setup(["a:1"]);
  f.resume.kick();
  f.resume.dispose();
  f.resume.kick();
  await vi.advanceTimersByTimeAsync(DELAY);
  expect(f.calls).toEqual([]);
});
