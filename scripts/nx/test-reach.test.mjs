// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createRequire } from "node:module";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { manifestReach, reachedFiles, reachOf, unitConfigPath } from "./test-reach.mjs";

describe("unit config reach", () => {
  test("reads the config a manifest's own unit command names", () => {
    const command = (value) => ({ nx: { targets: { "nx-unit": { command: value } } } });
    expect(unitConfigPath(command("node run unit --config pkg/vitest.config.ts --coverage"))).toBe(
      "pkg/vitest.config.ts",
    );
    expect(unitConfigPath(command("node run unit --config=pkg/vitest.config.ts"))).toBe(
      "pkg/vitest.config.ts",
    );
    expect(unitConfigPath(command("node run unit pkg"))).toBeNull();
    expect(unitConfigPath({ name: "@example/plain" })).toBeNull();
  });

  test("keeps the test and coverage globs outside the project, anchored at the run root", () => {
    const config = {
      test: {
        include: ["packages/relay/src/**/*.test.ts", "packages/hub/src/a.test.ts"],
        exclude: ["**/*.test.ts"],
        coverage: { include: ["packages/hub/src/a.ts", "!packages/hub/src/a.gen.ts"] },
      },
    };
    expect(reachOf(config, "packages/relay", "/repo")).toEqual([
      "packages/hub/src/a.test.ts",
      "packages/hub/src/a.ts",
      "!packages/hub/src/a.gen.ts",
    ]);
    expect(
      reachOf({ test: { root: "packages", include: ["hub/**/*.test.ts"] } }, "x", "/repo"),
    ).toEqual(["packages/hub/**/*.test.ts"]);
    expect(
      reachOf({ test: { include: ["packages/relay/**"] } }, "packages/relay", "/repo"),
    ).toEqual([]);
    expect(() => reachOf({ test: { include: "packages/**" } }, "packages/relay")).toThrow(
      "test.include must be an array of glob strings",
    );
  });

  test("names the reached files per project, honouring exclusions", () => {
    const reach = {
      "@example/relay": ["packages/hub/src/*.ts", "!packages/hub/src/b.ts"],
      "@example/other": ["packages/elsewhere/**"],
    };
    expect(
      reachedFiles(reach, ["packages/hub/src/a.ts", "packages/hub/src/b.ts", "packages/x.ts"]),
    ).toEqual({ "@example/relay": ["packages/hub/src/a.ts"] });
  });

  test("the cloud relay's coverage gate reaches the gateway and portal files it measures", async () => {
    const reach = await manifestReach("packages/cloud-relay/package.json");
    expect(reach).toEqual(
      expect.arrayContaining([
        "packages/gateway/src/http/step-up.ts",
        "packages/gateway/src/http/step-up.test.ts",
        "packages/gateway/portal/js/lib/gateway-passkey.js",
      ]),
    );
    expect(reach.some((glob) => glob.startsWith("packages/cloud-relay/"))).toBe(false);
  });

  test("unit caches include the wire fixtures and cross-project test targets", async () => {
    process.env.NX_DAEMON = "false";
    const require = createRequire(join(process.cwd(), "package.json"));
    const nxRoot = join(process.cwd(), "node_modules/nx/dist/src");
    const { readNxJson } = require(join(nxRoot, "config/nx-json.js"));
    const { createTaskHasher } = require(join(nxRoot, "hasher/create-task-hasher.js"));
    const { createProjectGraphAsync } = require(join(nxRoot, "project-graph/project-graph.js"));
    const { createTaskGraph } = require(join(nxRoot, "tasks-runner/create-task-graph.js"));
    const graph = await createProjectGraphAsync();
    const taskGraph = createTaskGraph(
      graph,
      {},
      ["@omnesis/cloud-relay", "@omnesis/core", "@omnesis/desktop-ui", "@omnesis/gateway"],
      ["nx-unit"],
      undefined,
      {},
    );
    const hasher = createTaskHasher(graph, readNxJson());
    const hash = (name) =>
      hasher.hashTask(
        taskGraph.tasks[`${name}:nx-unit`],
        taskGraph,
        process.env,
        process.cwd(),
        true,
      );
    const result = await hash("@omnesis/cloud-relay");
    expect(result.inputs.files).toEqual(
      expect.arrayContaining([
        "packages/gateway/src/http/step-up.ts",
        "packages/gateway/portal/js/components/cloud-pairing-login.js",
      ]),
    );
    expect(result.inputs.files).not.toContain("packages/gateway/src/runtime.ts");
    expect((await hash("@omnesis/core")).inputs.files).toEqual(
      expect.arrayContaining([
        "wire-fixtures/coverage-complete.json",
        "ios/Tests/OmnesisTests/wire-fixtures/coverage-complete.json",
        "android/core-transport/src/test/resources/wire-fixtures/coverage-complete.json",
      ]),
    );
    expect((await hash("@omnesis/gateway")).inputs.files).toEqual(
      expect.arrayContaining([
        "wire-fixtures/source-account-family.json",
        "wire-fixtures/privacy-policy-sections.json",
        "ios/Tests/OmnesisTests/wire-fixtures/privacy-policy-sections.json",
        "android/core-transport/src/test/resources/wire-fixtures/privacy-policy-sections.json",
      ]),
    );
    expect((await hash("@omnesis/desktop-ui")).inputs.files).toContain(
      "wire-fixtures/privacy-policy-sections.json",
    );
  });
});
