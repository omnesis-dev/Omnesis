// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { afterEach, expect, it, vi } from "vitest";
import { paced } from "./shared.js";

afterEach(() => vi.useRealTimers());

it("follows work that starts between two rare checks at once", async () => {
  vi.useFakeTimers();
  let busy = false;
  const work = vi.fn(() => Promise.resolve());
  const turn = paced(() => (busy ? 2_000 : 60_000), work);
  await turn();
  vi.advanceTimersByTime(5_000);
  await turn();
  expect(work).toHaveBeenCalledTimes(1);
  busy = true;
  await turn();
  expect(work).toHaveBeenCalledTimes(2);
  await turn();
  expect(work).toHaveBeenCalledTimes(2);
});
