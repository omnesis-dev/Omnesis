// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { expect, test } from "vitest";
import { z } from "zod";
import { reconcileDocumentsBody, upsertWithCursorBody } from "./documents.js";
import { prepareStructuredPageBody } from "./pending-source-page.js";

const page = {
  providerId: "example",
  sourceId: "inventory",
  cursor: {},
  hasMore: false,
  observationId: "inventory-observation",
};
const pending = (result: object) => ({
  id: "00000000-0000-4000-8000-000000000001",
  writeEpoch: 0,
  result,
});

test("whole-source and partition certifications survive validation and durable preparation", () => {
  for (const snapshot of [
    { presentExternalIds: [], membershipCoverage: "all-history" },
    {
      presentClaims: [
        { partition: "complete", ids: [], membershipCoverage: "all-history" },
        { partition: "windowed", ids: [] },
      ],
    },
    { presentExternalIds: [] },
  ]) {
    expect(upsertWithCursorBody.parse({ ...page, ...snapshot })).toMatchObject(snapshot);
    expect(reconcileDocumentsBody.parse({ ...page, ...snapshot })).toMatchObject(snapshot);
    expect(prepareStructuredPageBody.parse(pending({ ...page, ...snapshot })).result).toMatchObject(
      snapshot,
    );
  }
});

test("orphaned, contradictory, invalid and partial certifications are refused before journalling", () => {
  for (const snapshot of [
    { membershipCoverage: "all-history" },
    { presentClaims: [], membershipCoverage: "all-history" },
    { presentExternalIds: [], presentClaims: [], membershipCoverage: "all-history" },
    { presentExternalIds: [], membershipCoverage: "recent" },
    { presentExternalIds: [], membershipCoverage: "all-history", hasMore: true },
    {
      presentClaims: [{ partition: "complete", ids: [], membershipCoverage: "all-history" }],
      hasMore: true,
    },
  ]) {
    expect(upsertWithCursorBody.safeParse({ ...page, ...snapshot }).success).toBe(false);
    expect(reconcileDocumentsBody.safeParse({ ...page, ...snapshot }).success).toBe(false);
    expect(prepareStructuredPageBody.safeParse(pending({ ...page, ...snapshot })).success).toBe(
      false,
    );
  }
});

test("new wire certifications need a stable observation identity, while durable preparation uses its UUID", () => {
  const certified = {
    providerId: "example",
    sourceId: "inventory",
    cursor: {},
    hasMore: false,
    presentExternalIds: [],
    membershipCoverage: "all-history",
  };
  expect(upsertWithCursorBody.safeParse(certified).success).toBe(false);
  expect(reconcileDocumentsBody.safeParse(certified).success).toBe(false);
  expect(prepareStructuredPageBody.safeParse(pending(certified)).success).toBe(true);
});

test("v0.8.1 document envelopes strip additive certification while its journal preserves opaque result fields", () => {
  // The v0.8.1 route and claim envelopes are ordinary z.object shapes (not strict).
  // Its pending result uses passthrough; these are those relevant legacy boundaries.
  const legacyClaim = z.object({ partition: z.string(), ids: z.array(z.string()) });
  const legacy = z.object({
    presentExternalIds: z.array(z.string()).optional(),
    presentClaims: z.array(legacyClaim).optional(),
  });
  const certified = { presentExternalIds: [], membershipCoverage: "all-history" };
  expect(legacy.parse(certified)).toEqual({ presentExternalIds: [] });
  expect(
    legacy.parse({
      presentClaims: [{ partition: "complete", ids: [], membershipCoverage: "all-history" }],
    }),
  ).toEqual({ presentClaims: [{ partition: "complete", ids: [] }] });
  expect(legacy.passthrough().parse(certified)).toEqual(certified);
});
