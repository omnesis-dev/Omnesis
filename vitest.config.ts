// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    dedupe: ["preact", "htm"],
  },
  test: {
    // DOM tests need Preact's renderer and hooks on one module graph. Inline
    // their imports so native dependency loading cannot split hook state.
    server: {
      deps: { inline: ["preact", "htm"] },
    },
    globals: false,
    // Fork pool gives each test file a fresh process — important for the
    // many suites that open unique per-test SQLite paths and hold native
    // handles (better-sqlite3, duckdb, node-llama-cpp).
    pool: "forks",
    // Direct focused invocations also need a bounded budget on shared hosts.
    maxWorkers: 4,
    // Let child processes write logs directly. Routing every line through the
    // worker RPC can leave an onUserConsoleLog call pending while a short-lived
    // fork exits, which Vitest reports as an EnvironmentTeardownError even
    // though every assertion passed.
    disableConsoleIntercept: true,
    testTimeout: 30000,
    // The desktop runtime suites cover the macOS app on any host; suites for another system name it.
    env: { OMNESIS_DESKTOP_TEST_PLATFORM: "darwin" },
    // scripts/codemod-core-imports.test.mjs deliberately uses node:test, so it
    // is not globbed here; the release tooling tests and the PII guard run
    // under vitest from scripts/.
    include: [
      "evals/brain-tasks/src/**/*.test.ts",
      "evals/briefs/src/**/*.test.ts",
      "evals/image-captions/src/**/*.test.ts",
      "evals/privacy/*.test.ts",
      "evals/search/src/**/*.test.ts",
      "evals/speakers/src/**/*.test.ts",
      "evals/watch/*.test.ts",
      "evals/universes/**/_build/*.test.mjs",
      "signin-page/*.test.mjs",
      "extension/src/**/*.test.ts",
      "extension/scripts/**/*.test.mjs",
      "packages/**/*.test.ts",
      "packages/tailnet-helper/*.test.mjs",
      "scripts/tailnet-helper/**/*.test.mjs",
      "skills/**/*.test.ts",
      "scripts/demo-host/**/*.test.ts",
      "scripts/release/**/*.test.mjs",
      "scripts/site/**/*.test.mjs",
      "scripts/i18n/**/*.test.mjs",
      "scripts/docker/**/*.test.mjs",
      "scripts/desktop/**/*.test.mjs",
      "scripts/surfaces/**/*.test.mjs",
      "scripts/desktop/**/*.test.ts",
      "scripts/ci/**/*.test.mjs",
      "scripts/install-e2e/**/*.test.mjs",
      "scripts/nx/**/*.test.mjs",
      "scripts/build-projects.test.mjs",
      "scripts/pii-scan.test.mjs",
      "scripts/test-stability.test.mjs",
      "scripts/text-files.test.mjs",
      "scripts/typecheck-lanes.test.mjs",
      "scripts/dev-scripts-smoke.test.mjs",
      "scripts/instance-token.test.mjs",
      "scripts/ios-identity.test.mjs",
      "scripts/gateway-boot-budget.test.mjs",
      "scripts/run-e2e.test.mjs",
      "scripts/run-e2e-status.test.mjs",
      "scripts/run-check.test.mjs",
      "scripts/check-reporter.test.mjs",
      "scripts/check-parity.test.mjs",
      "scripts/record-replay-scenario.test.mjs",
      "scripts/lib/brain-cassette.test.mjs",
      "scripts/lib/patched-files.test.mjs",
      "scripts/lib/check-process.test.mjs",
      "scripts/lib/is-entry-script.test.mjs",
      "scripts/lib/retained-fixture-command.test.mjs",
      "scripts/lib/decision-cassette.test.mjs",
      "scripts/lib/decision-agreement.test.mjs",
      "scripts/website-docs.test.mjs",
      "scripts/render-arch-substrate.test.mjs",
      "scripts/render-watch-examples.test.mjs",
      "scripts/render-sweep-examples.test.mjs",
    ],
  },
});
