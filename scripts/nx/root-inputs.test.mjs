// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { bundles } from "./bundles.mjs";

const require = createRequire(join(process.cwd(), "package.json"));
const nxRoot = join(process.cwd(), "node_modules/nx/dist/src");
const { readNxJson } = require(join(nxRoot, "config/nx-json.js"));
const { createTaskHasher } = require(join(nxRoot, "hasher/create-task-hasher.js"));
const { createProjectGraphAsync } = require(join(nxRoot, "project-graph/project-graph.js"));
const { createTaskGraph } = require(join(nxRoot, "tasks-runner/create-task-graph.js"));

const rootTargets = ["nx-guards", "nx-lint", "nx-typecheck-all"];
const nestedInputs = [
  "evals/brain-life/owner-dispatch.mts",
  "evals/universes/sacha-bellamy/_build/memory-passages.test.mjs",
  "packages/cli/src/commands/connect.ts",
  "packages/cli/src/commands/connect.test.ts",
  "packages/collector/src/e2e/brain-rhythm.e2e.test.ts",
  "extension/src/push/client.ts",
];

describe("root-wide Nx cache inputs", () => {
  test("hash every nested production and test input", async () => {
    process.env.NX_DAEMON = "false";
    const graph = await createProjectGraphAsync();
    const taskGraph = createTaskGraph(graph, {}, ["omnesis-workspace"], rootTargets, undefined, {});
    const hasher = createTaskHasher(graph, readNxJson());

    for (const task of Object.values(taskGraph.tasks)) {
      const result = await hasher.hashTask(task, taskGraph, process.env, process.cwd(), true);
      const files = result.inputs.files;
      expect(files, task.target.target).toEqual(expect.arrayContaining(nestedInputs));
    }
  });

  test("keeps universe validation in the affected repository guard", () => {
    const guard = readFileSync("scripts/nx/run-global-guards.mjs", "utf8");
    expect(guard).toContain('run("npm", ["run", "validate-universes"])');
  });
});

describe("offline evaluation inputs", () => {
  test("covers the same owner context code in scoped and full validation", async () => {
    process.env.NX_DAEMON = "false";
    const graph = await createProjectGraphAsync();
    const name = "omnesis-evals";
    const targets = ["nx-unit", "nx-typecheck"];
    const taskGraph = createTaskGraph(graph, {}, [name], targets, undefined, {});
    const hasher = createTaskHasher(graph, readNxJson());
    const commands = {
      "nx-unit": "node scripts/nx/run-project-task.mjs unit evals",
      "nx-typecheck": "node scripts/nx/run-project-task.mjs typecheck evals/brain-life",
    };
    for (const target of targets) {
      const task = taskGraph.tasks[`${name}:${target}`];
      expect(graph.nodes[name].data.targets[target].options.command).toBe(commands[target]);
      const result = await hasher.hashTask(task, taskGraph, process.env, process.cwd(), true);
      expect(result.inputs.files, target).toEqual(
        expect.arrayContaining([
          "evals/brain-life/owner-dispatch.mts",
          "evals/universes/sacha-bellamy/_build/memory-passages.test.mjs",
          "packages/agent/src/backend.ts",
          "packages/gateway/src/brain/knowledge/page-directory.ts",
          "packages/collector/src/e2e/synth-harness.ts",
          "packages/providers/browser-history/src/index.ts",
          "packages/providers/plaid/src/index.ts",
        ]),
      );
    }
    const solution = JSON.parse(readFileSync("tsconfig.json", "utf8"));
    expect(solution.references).toContainEqual({ path: "evals/brain-life" });
  });
});

describe("Nx behavioral bundle registration", () => {
  test("every planned bundle resolves through Nx's real root task graph", async () => {
    process.env.NX_DAEMON = "false";
    const graph = await createProjectGraphAsync();
    for (const name of Object.keys(bundles)) {
      const target = `nx-bundle-${name}`;
      // One target at a time follows `checks:affected`: Nx silently ignores absent
      // targets in a multi-target request, which would hide a missing registration.
      const taskGraph = createTaskGraph(graph, {}, ["omnesis-workspace"], [target], undefined, {});
      expect(taskGraph.tasks[`omnesis-workspace:${target}`]?.target).toEqual({
        project: "omnesis-workspace",
        target,
      });
      const registered = graph.nodes["omnesis-workspace"].data.targets[target];
      expect(registered.executor, name).toBe("nx:run-commands");
      expect(registered.options.command, name).toBe(`node scripts/nx/run-bundle.mjs ${name}`);
    }
  });
});
