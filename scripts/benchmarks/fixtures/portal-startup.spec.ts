// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { expect, test } from "@playwright/test";

test("portal startup measurement @portal-startup-measurement", async ({ request }) => {
  expect((await request.get("/health", { timeout: 10_000 })).status()).toBe(200);
  process.stdout.write("PORTAL_STARTUP_MEASUREMENT_READY\n");
});
