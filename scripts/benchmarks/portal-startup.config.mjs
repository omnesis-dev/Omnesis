// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { fileURLToPath } from "node:url";

const { default: imported } = await import(
  new URL("../../playwright.config.ts", import.meta.url).href
);
const original = imported.default ?? imported;

// See #1811 — a measurement ceiling, never the portal correctness budget.
export default {
  ...original,
  // Playwright starts webServer before loading test modules. The marker keeps
  // that same startup path without running or collecting unrelated UI tests.
  testDir: fileURLToPath(new URL("./fixtures", import.meta.url)),
  testMatch: ["portal-startup.spec.ts"],
  retries: 0,
  outputDir: process.env.OMNESIS_PORTAL_MEASUREMENT_OUTPUT,
  webServer: {
    ...original.webServer,
    cwd: fileURLToPath(new URL("../../", import.meta.url)),
    timeout: 180_000,
    reuseExistingServer: false,
  },
};
