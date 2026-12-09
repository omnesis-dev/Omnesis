// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath
import { randomUUID } from "node:crypto";
import { Hono } from "hono";
import { expect, test, vi } from "vitest";
import { SCOPE_ADMIN, SCOPE_READ } from "@omnesis/types";
import { strictRoute } from "../scope.js";
import { errorResponse, HttpError } from "../errors.js";
import { mountSyncStateRoutes } from "./documents.js";
import type { AppEnv } from "./types.js";

function fixture(options: { readOnly?: boolean; foreign?: boolean; leaseLost?: boolean } = {}) {
  const app = strictRoute(new Hono<AppEnv>());
  app.use("*", async (c, next) => {
    c.set("auth", {
      authMethod: "bearer",
      scopes: [options.readOnly ? SCOPE_READ : SCOPE_ADMIN],
      tokenId: null,
      deviceId: null,
    });
    await next();
  });
  app.onError((error, c) =>
    error instanceof HttpError ? errorResponse(c, error) : c.json({ error: error.message }, 500),
  );
  const sourceService = {
    cursorRowFor: () => "",
    pageLeaseGate: async () => ({ rejected: false, reconcile: true }),
    sourceAccountAuthority: () => () => {
      if (options.foreign) throw new HttpError(403, "FORBIDDEN", "Foreign source");
    },
    pageWriteAuthority: () => () => {
      if (options.leaseLost) throw new HttpError(409, "SYNC_LEASE_CHANGED", "Lease changed");
      return { deletionAuthority: true, reconcileAuthority: true };
    },
    membershipInventoryLeaseGeneration: () => "opaque-grant",
  };
  const context = vi.fn(async () => ({ supported: true, generation: randomUUID() }));
  const reconcile = vi.fn(async () => ({
    completed: true,
    membershipInventory: { supported: true, generation: randomUUID() },
  }));
  mountSyncStateRoutes(app, {
    // The inventory routes read through the document service, never the database.
    db: {} as any,
    documentService: { membershipInventories: { context, reconcile } } as any,
    sourceService: sourceService as any,
  });
  return { app, context, reconcile };
}
test.each([{ readOnly: true }, { foreign: true }, { leaseLost: true }])(
  "inventory status/reconcile cannot bypass existing source authority (%j)",
  async (options) => {
    const f = fixture(options);
    const get = await f.app.request(
      "/sync-state/fixture:inventory/membership-inventory?writeEpoch=1&paramsFingerprint=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    );
    expect(get.status).toBe(options.leaseLost ? 409 : 403);
    expect(f.context).not.toHaveBeenCalled();
    const post = await f.app.request(
      "/sync-state/fixture:inventory/membership-inventory/reconcile",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ id: randomUUID(), pendingPageId: randomUUID(), writeEpoch: 1 }),
      },
    );
    expect(post.status).toBe(options.leaseLost ? 409 : 403);
    expect(f.reconcile).not.toHaveBeenCalled();
  },
);
test("status and postcommit routes validate bounded references before backend calls", async () => {
  const f = fixture();
  expect(
    (
      await f.app.request(
        "/sync-state/fixture:inventory/membership-inventory?writeEpoch=1&paramsFingerprint=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      )
    ).status,
  ).toBe(200);
  expect(f.context).toHaveBeenCalledTimes(1);
  expect(
    (
      await f.app.request(
        "/sync-state/fixture:inventory/membership-inventory?writeEpoch=not-an-epoch",
      )
    ).status,
  ).toBe(400);
  const post = await f.app.request("/sync-state/fixture:inventory/membership-inventory/reconcile", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ id: "forged", pendingPageId: randomUUID(), writeEpoch: 1 }),
  });
  expect(post.status).toBe(400);
  expect(f.reconcile).not.toHaveBeenCalled();
});
