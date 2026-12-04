// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath
import { randomUUID } from "node:crypto";
import { expect, test } from "vitest";
import { upsertWithCursorBody } from "./documents.js";
import { prepareStructuredPageBody } from "./pending-source-page.js";
import { reconcileMembershipInventoryBody } from "./membership-inventory.js";
const page = {
  paramsFingerprint: "a".repeat(64),
  id: randomUUID(),
  generation: randomUUID(),
  sequence: 0,
  additions: [],
  removals: [],
};
const body = {
  providerId: "fixture",
  sourceId: "fixture:inventory",
  cursor: {},
  hasMore: true,
  wipeEpoch: 1,
  pendingPageId: randomUUID(),
  inventoryPage: page,
};
test("bounded append requires durable identity and rejects mixed or partial seals", () => {
  expect(upsertWithCursorBody.safeParse(body).success).toBe(true);
  for (const invalid of [
    { pendingPageId: undefined },
    { wipeEpoch: undefined },
    { presentExternalIds: [] },
    { presentClaims: [] },
    { membershipCoverage: "all-history" },
    { inventoryPage: { ...page, seal: true } },
    { inventoryPage: { ...page, additions: Array(501).fill("id") } },
    { inventoryPage: { ...page, sequence: -1 } },
  ])
    expect(upsertWithCursorBody.safeParse({ ...body, ...invalid }).success).toBe(false);
  expect(
    upsertWithCursorBody.safeParse({
      ...body,
      hasMore: false,
      inventoryPage: { ...page, seal: true },
    }).success,
  ).toBe(true);
  expect(
    prepareStructuredPageBody.safeParse({
      id: body.pendingPageId,
      writeEpoch: 1,
      result: { cursor: {}, hasMore: true, inventoryPage: page },
    }).success,
  ).toBe(true);
  expect(
    prepareStructuredPageBody.safeParse({
      id: body.pendingPageId,
      writeEpoch: 1,
      result: { cursor: {}, hasMore: true, inventoryPage: { ...page, seal: true } },
    }).success,
  ).toBe(false);
});
test("postcommit reconcile has bounded UUID references, never caller-supplied membership", () => {
  const input = { id: page.id, pendingPageId: body.pendingPageId, writeEpoch: 1 };
  expect(reconcileMembershipInventoryBody.safeParse(input).success).toBe(true);
  expect(reconcileMembershipInventoryBody.safeParse({ ...input, id: "relabel" }).success).toBe(
    false,
  );
  expect(
    reconcileMembershipInventoryBody.parse({ ...input, presentExternalIds: ["forged"] }),
  ).toEqual(input);
});

test("checkpoint and snapshot factory hashes survive durable validation and reject raw tokens", () => {
  const checkpoint = "c".repeat(64);
  const inventory = { ...page, checkpoint };
  expect(
    upsertWithCursorBody.parse({ ...body, inventoryPage: inventory }).inventoryPage?.checkpoint,
  ).toBe(checkpoint);
  expect(
    prepareStructuredPageBody.parse({
      id: randomUUID(),
      writeEpoch: 1,
      result: { cursor: {}, hasMore: true, inventoryPage: inventory },
    }).result.inventoryPage?.checkpoint,
  ).toBe(checkpoint);
  expect(
    upsertWithCursorBody.safeParse({
      ...body,
      inventoryPage: { ...inventory, checkpoint: "raw-page-token" },
    }).success,
  ).toBe(false);
  const snapshot = {
    ...body,
    inventoryPage: undefined,
    presentExternalIds: [],
    snapshotParamsFingerprint: checkpoint,
  };
  expect(upsertWithCursorBody.parse(snapshot).snapshotParamsFingerprint).toBe(checkpoint);
  expect(
    prepareStructuredPageBody.parse({
      id: randomUUID(),
      writeEpoch: 1,
      result: {
        cursor: {},
        hasMore: false,
        presentExternalIds: [],
        snapshotParamsFingerprint: checkpoint,
      },
    }).result.snapshotParamsFingerprint,
  ).toBe(checkpoint);
  expect(
    upsertWithCursorBody.safeParse({ ...snapshot, snapshotParamsFingerprint: "not-a-hash" })
      .success,
  ).toBe(false);
  expect(
    prepareStructuredPageBody.parse({
      id: randomUUID(),
      writeEpoch: 1,
      result: { cursor: {}, hasMore: false, presentExternalIds: [] },
    }).result.snapshotParamsFingerprint,
  ).toBeUndefined();
});
