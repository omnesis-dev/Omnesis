// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { vi } from "vitest";
import type { TestApplication } from "./harness.js";

/**
 * `node:timers/promises` over the global timers, which a test can replace:
 * `vi.mock("node:timers/promises", () => import("../../testing/timers.js"))`.
 */
export function setTimeout<T>(
  ms: number,
  value: T,
  { signal }: { signal?: AbortSignal } = {},
): Promise<T> {
  return new Promise((resolve, reject) => {
    const stop = (): void => {
      clearTimeout(timer);
      reject(new DOMException("The wait was aborted.", "AbortError"));
    };
    const timer = globalThis.setTimeout(() => {
      signal?.removeEventListener("abort", stop);
      resolve(value);
    }, ms);
    if (signal?.aborted) stop();
    else signal?.addEventListener("abort", stop, { once: true });
  });
}

/** Stops the clock, except for what the harness itself waits on. */
export const stopClock = (): void =>
  void vi.useFakeTimers({
    toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"],
  });

/** Lets time pass, with everything that follows from it. */
export async function pass(ui: TestApplication, ms: number): Promise<void> {
  await vi.advanceTimersByTimeAsync(ms);
  await ui.settle();
}
