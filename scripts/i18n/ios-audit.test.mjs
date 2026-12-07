// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { expect, it } from "vitest";

// Holds the iOS app to its recorded hardcoded-text baseline: a file may only
// lose hardcoded `Text()` literals. After moving strings into the catalog,
// lower the baseline with `node scripts/i18n/ios-audit.mjs --update`.
it("keeps iOS hardcoded Text() literals at or below the baseline", () => {
  const result = spawnSync(process.execPath, [resolve(import.meta.dirname, "ios-audit.mjs")], {
    encoding: "utf8",
  });
  expect(result.status, result.stderr).toBe(0);
});
