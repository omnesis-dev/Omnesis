// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { Hono } from "hono";
import { Scope } from "@omnesis/types";
import { expect, test, vi } from "vitest";
import { strictRoute } from "../scope.js";
import { mountSyncStateRoutes } from "./documents.js";
import type { AppEnv } from "./types.js";

test.each([
  { writeEpoch: undefined, accepted: true },
  { writeEpoch: 0, accepted: false },
  { writeEpoch: 3, accepted: false },
  { writeEpoch: 4, accepted: true },
])(
  "scoped progress write at epoch $writeEpoch after reset to 4",
  async ({ writeEpoch, accepted }) => {
    const app = strictRoute(new Hono<AppEnv>());
    app.use("*", async (c, next) => {
      c.set("auth", {
        authMethod: "bearer",
        scopes: [Scope("write:fixture")],
        tokenId: null,
        deviceId: null,
      });
      await next();
    });
    const setLegacySyncState = vi.fn(
      async (_id, _cursor, _meta, epoch, row) => epoch === 4 && row === "device-a",
    );
    mountSyncStateRoutes(app, {
      db: {} as any,
      documentService: { getWipeEpoch: () => 4, setLegacySyncState } as any,
      sourceService: { cursorRowFor: () => "device-a", sourceWireAuthority: () => () => {} } as any,
    });
    const response = await app.request("/sync-state/fixture:example", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ cursor: { offset: 42 }, writeEpoch }),
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(accepted ? { ok: true } : { ok: false, rejected: true });
  },
);
