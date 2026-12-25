// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { describe, expect, test } from "vitest";
import { parse } from "yaml";

const workflow = parse(
  readFileSync(new URL("../../.github/workflows/mobile-journeys.yml", import.meta.url), "utf8"),
);

// These workflow expressions use the shared JavaScript-compatible equality,
// short-circuit and format subset, evaluated from the actual parsed workflow.
function concurrency(
  event,
  sha,
  { number = 42, ref = "refs/heads/main", platforms = "both" } = {},
) {
  const context = {
    github: { event_name: event, sha, ref, event: { pull_request: { number } } },
    inputs: { platforms },
    format: (pattern, ...values) => pattern.replace(/\{(\d+)\}/gu, (_, index) => values[index]),
  };
  const evaluate = (value) =>
    value.replace(/\$\{\{([\s\S]*?)\}\}/gu, (_, expression) =>
      runInNewContext(expression, context, { timeout: 1000 }),
    );
  return {
    group: evaluate(workflow.concurrency.group),
    cancel: evaluate(workflow.concurrency["cancel-in-progress"]) === "true",
  };
}

describe("mobile journey concurrency", () => {
  test("different main commits cannot replace one another's pending journey run", () => {
    const first = concurrency("push", "a".repeat(40));
    const second = concurrency("push", "b".repeat(40));
    expect(first.group).not.toBe(second.group);
    expect(first.cancel).toBe(false);
    expect(second.cancel).toBe(false);
  });

  test("a newer commit on the same pull request replaces its older run only", () => {
    const first = concurrency("pull_request", "a".repeat(40));
    const second = concurrency("pull_request", "b".repeat(40));
    expect(first.group).toBe(second.group);
    expect(first.cancel).toBe(true);
    expect(second.cancel).toBe(true);
    expect(concurrency("pull_request", "b".repeat(40), { number: 43 }).group).not.toBe(first.group);
  });

  test("scheduled and manual runs retain their event, revision and ref boundaries", () => {
    const sha = "a".repeat(40);
    const groups = ["push", "schedule", "workflow_dispatch"].map((event) =>
      concurrency(event, sha),
    );
    expect(new Set(groups.map((run) => run.group)).size).toBe(3);
    expect(groups.every((run) => !run.cancel)).toBe(true);
    expect(concurrency("workflow_dispatch", sha).group).not.toBe(
      concurrency("workflow_dispatch", "b".repeat(40)).group,
    );
    expect(concurrency("workflow_dispatch", sha).group).not.toBe(
      concurrency("workflow_dispatch", sha, { ref: "refs/heads/release/0.9" }).group,
    );
  });

  test("repeated manual dispatches of one revision keep the existing shared pending slot", () => {
    expect(concurrency("workflow_dispatch", "a".repeat(40), { platforms: "ios" })).toEqual(
      concurrency("workflow_dispatch", "a".repeat(40), { platforms: "android" }),
    );
  });
});

test("both platforms run on a change to the gateway share contract alone", () => {
  const paths = workflow.on.pull_request.paths;
  const selection = workflow.jobs.changes.steps.find((step) => step.id === "paths").run;
  const shared = new RegExp(selection.match(/shared='([^']+)'/u)[1], "u");
  for (const path of [
    "packages/gateway/src/shares/service.ts",
    "packages/gateway/src/http/routes/shares.ts",
    "packages/gateway/src/http/schemas/notes.ts",
  ]) {
    expect(
      paths.some((pattern) =>
        pattern.endsWith("/**") ? path.startsWith(pattern.slice(0, -2)) : path === pattern,
      ),
      path,
    ).toBe(true);
    expect(path).toMatch(shared);
  }
  expect("packages/gateway/src/http/routes/unrelated.ts").not.toMatch(shared);
});
