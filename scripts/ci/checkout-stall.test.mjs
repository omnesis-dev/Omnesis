// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { parse } from "yaml";

const root = join(import.meta.dirname, "..", "..");
const workflows = join(root, ".github", "workflows");
const actions = join(root, ".github", "actions");

const relative = (path) => path.slice(root.length + 1);
const isCheckout = (step) =>
  typeof step?.uses === "string" && step.uses.startsWith("actions/checkout@");

const workflowJobs = readdirSync(workflows)
  .filter((file) => /\.ya?ml$/u.test(file))
  .flatMap((file) => {
    const path = join(workflows, file);
    const doc = parse(readFileSync(path, "utf8"));
    return Object.entries(doc.jobs ?? {}).map(([name, job]) => ({
      id: `${relative(path)} ${name}`,
      timeout: job["timeout-minutes"],
      steps: job.steps ?? [],
    }));
  });

const compositeActions = existsSync(actions)
  ? readdirSync(actions, { recursive: true })
      .filter((file) => /(^|[\\/])action\.ya?ml$/u.test(file))
      .map((file) => join(actions, file))
  : [];

// Every checkout attempt is bounded and paired with one retry.
const ATTEMPT_MINUTES = 5;
const LOW_SPEED_ENV = { GIT_HTTP_LOW_SPEED_LIMIT: "1000", GIT_HTTP_LOW_SPEED_TIME: "60" };
const retryCondition = (id) => `steps.${id}.outcome == 'failure'`;

const attempts = workflowJobs.flatMap((job) =>
  job.steps
    .map((step, index) => ({ job, step, index }))
    .filter(
      ({ step }) => isCheckout(step) && !/^steps\..+\.outcome == 'failure'$/u.test(step.if ?? ""),
    ),
);

// A checkout fetch can hang where neither actions/checkout's retry (it
// retries only a fetch that exits non-zero) nor curl's low-speed check
// (GIT_HTTP_LOW_SPEED_*, evaluated only while curl's own loop runs) ends it:
// such fetches have held jobs for an hour (#2368). So every checkout is an
// attempt the runner stops after ATTEMPT_MINUTES, marked continue-on-error,
// followed by an identical retry that runs only when the attempt failed or
// timed out. Normal checkouts take under a minute; macOS x64 runners
// occasionally take three or four.
describe("every checkout is bounded and retried", () => {
  test("there are checkouts", () => {
    expect(attempts.length).toBeGreaterThan(50);
  });

  // The runner offers no step time limit inside a composite action, and a
  // local action cannot run before the repository is checked out.
  for (const path of compositeActions) {
    test(`${relative(path)} has no checkout`, () => {
      const doc = parse(readFileSync(path, "utf8"));
      expect((doc.runs?.steps ?? []).filter(isCheckout)).toEqual([]);
    });
  }

  for (const { job, step, index } of attempts) {
    const name = `${job.id} step ${index}`;
    test(`${name} is a bounded attempt`, () => {
      expect(step.uses).toMatch(/^actions\/checkout@[0-9a-f]{40}$/u);
      expect(step.id).toMatch(/^checkout(-\d+)?$/u);
      expect(step.if).toBeUndefined();
      expect(step["timeout-minutes"]).toBe(ATTEMPT_MINUTES);
      expect(step["continue-on-error"]).toBe(true);
      expect(step.env).toMatchObject(LOW_SPEED_ENV);
    });

    test(`${name} is followed by its retry`, () => {
      const retry = job.steps[index + 1];
      expect(retry?.if).toBe(retryCondition(step.id));
      expect(retry.uses).toBe(step.uses);
      expect(retry.with).toEqual(step.with);
      expect(retry.env).toEqual(step.env);
      expect(retry["timeout-minutes"]).toBe(ATTEMPT_MINUTES);
      expect(retry["continue-on-error"]).toBeUndefined();
      expect(retry.id).toBeUndefined();
    });
  }

  // Every checkout step is an attempt or the retry right after one.
  for (const job of workflowJobs) {
    job.steps.forEach((step, index) => {
      if (!isCheckout(step) || attempts.some((a) => a.job === job && a.index === index)) return;
      test(`${job.id} step ${index} retries the attempt before it`, () => {
        const previous = job.steps[index - 1];
        expect(isCheckout(previous)).toBe(true);
        expect(step.if).toBe(retryCondition(previous.id));
      });
    });
  }

  // Two timed-out attempts must leave the job time to do its work.
  for (const job of workflowJobs) {
    const count = attempts.filter((a) => a.job === job).length;
    if (count === 0 || typeof job.timeout !== "number") continue;
    test(`${job.id} has time for its checkouts to be retried`, () => {
      expect(job.timeout).toBeGreaterThanOrEqual(2 * ATTEMPT_MINUTES * count + 5);
    });
  }
});
