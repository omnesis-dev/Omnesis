// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { expect, test, vi } from "vitest";
import { ResourceBudget } from "./resource-budget.js";

test("a live limit change admits FIFO work and a failed operation returns its slot", async () => {
  const budget = new ResourceBudget(1);
  const starts: number[] = [];
  const finish: Array<() => void> = [];
  const jobs = [0, 1, 2].map((id) =>
    budget.run(async () => {
      starts.push(id);
      await new Promise<void>((resolve) => finish.push(resolve));
      if (id === 0) throw new Error("fixture failure");
      return id;
    }),
  );
  const settled = Promise.allSettled(jobs);
  expect(starts).toEqual([0]);
  budget.setLimit(2);
  await Promise.resolve();
  expect(starts).toEqual([0, 1]);
  budget.setLimit(1);
  finish.shift()!();
  await Promise.resolve();
  await Promise.resolve();
  expect(starts).toEqual([0, 1]);
  finish.shift()!();
  await Promise.resolve();
  await Promise.resolve();
  await vi.waitFor(() => expect(starts).toEqual([0, 1, 2]));
  finish.shift()!();
  expect(await settled).toMatchObject([{ status: "rejected" }, { value: 1 }, { value: 2 }]);
});

test("cancelled queued work settles immediately and never consumes a slot", async () => {
  const budget = new ResourceBudget(1);
  let release!: () => void;
  const active = budget.run(
    () =>
      new Promise<void>((resolve) => {
        release = resolve;
      }),
  );
  const controller = new AbortController();
  const operation = vi.fn(async () => "unexpected");
  const queued = budget.run(operation, controller.signal);
  controller.abort(new Error("fixture cancelled"));
  await expect(queued).rejects.toThrow("fixture cancelled");
  expect(operation).not.toHaveBeenCalled();
  release();
  await active;
  await expect(budget.run(async () => "next")).resolves.toBe("next");
});
