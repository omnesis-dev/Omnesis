// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { parse } from "yaml";

const root = join(import.meta.dirname, "..", "..");
const workflows = join(root, ".github", "workflows");
const actions = join(root, ".github", "actions");

const yamlFiles = [
  ...readdirSync(workflows)
    .filter((file) => /\.ya?ml$/u.test(file))
    .map((file) => join(workflows, file)),
  ...(existsSync(actions)
    ? readdirSync(actions, { recursive: true })
        .filter((file) => /(^|[\\/])action\.ya?ml$/u.test(file))
        .map((file) => join(actions, file))
    : []),
];

const checkouts = yamlFiles.flatMap((path) => {
  const doc = parse(readFileSync(path, "utf8"));
  const jobs = doc.jobs
    ? Object.entries(doc.jobs).map(([name, job]) => [name, job.steps ?? []])
    : [["runs", doc.runs?.steps ?? []]];
  return jobs.flatMap(([name, steps]) =>
    steps
      .map((step, index) => ({ step, id: `${path.slice(root.length + 1)} ${name} step ${index}` }))
      .filter(({ step }) => step.uses?.startsWith("actions/checkout@")),
  );
});

// actions/checkout retries a git fetch that fails, up to three attempts, but
// not one that stops receiving data without failing: such a fetch has held a
// job until its timeout (#2368). Git aborts an HTTP transfer that stays below
// GIT_HTTP_LOW_SPEED_LIMIT bytes per second for GIT_HTTP_LOW_SPEED_TIME
// seconds, which turns the stall into a failure that checkout's own retry
// handles. Normal checkouts move megabytes per second and finish in under
// a minute and a half. The variables sit on the checkout step only, so the
// installer and the tests that read them still see their own defaults.
describe("every checkout fails a stalled fetch so checkout retries it", () => {
  test("there are checkouts", () => {
    expect(checkouts.length).toBeGreaterThan(50);
  });

  for (const { id, step } of checkouts) {
    test(id, () => {
      expect(step.env).toMatchObject({
        GIT_HTTP_LOW_SPEED_LIMIT: "1000",
        GIT_HTTP_LOW_SPEED_TIME: "60",
      });
    });
  }
});
