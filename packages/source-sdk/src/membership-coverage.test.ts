// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { expect, test } from "vitest";
import { syncPage } from "./source.js";

test("syncPage preserves explicit membership coverage without granting it to legacy pages", () => {
  expect(
    syncPage([], {}, { presentExternalIds: [], membershipCoverage: "all-history" }),
  ).toMatchObject({ presentExternalIds: [], membershipCoverage: "all-history" });
  expect(syncPage([], {}, { presentExternalIds: [] }).membershipCoverage).toBeUndefined();
  const claims = [{ partition: "complete", ids: [], membershipCoverage: "all-history" as const }];
  expect(syncPage([], {}, { presentClaims: claims }).presentClaims).toEqual(claims);
});
