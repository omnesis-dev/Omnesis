// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { Hono } from "hono";
import { describe, expect, test, vi } from "vitest";
import { SCOPE_ADMIN } from "@omnesis/types";
import { mountUrlCanonicalizerRoutes } from "./url-canonicalizers.js";
import type { AdminRoutesDeps } from "./internals.js";
import type { AppEnv } from "../types.js";

const path = "/admin/url-canonicalizers/recompute-source-urls";

function fixture(recompute: () => Promise<{ scanned: number; touched: number }>) {
  const service = {
    recompute: vi.fn(recompute),
    request: vi.fn(() => ({ status: "pending" as const })),
  };
  const app = new Hono<AppEnv>();
  app.use("*", async (c, next) => {
    c.set("auth", { authMethod: "bearer", deviceId: null, tokenId: null, scopes: [SCOPE_ADMIN] });
    await next();
  });
  mountUrlCanonicalizerRoutes(app, {
    sourceUrlRecanonicalization: service,
  } as unknown as AdminRoutesDeps);
  return { app, service };
}

describe("source URL repair response compatibility", () => {
  test.each(["", "?background=false"])(
    "legacy request %s waits and keeps the exact result shape",
    async (query) => {
      let finish!: (result: { scanned: number; touched: number }) => void;
      const completion = new Promise<{ scanned: number; touched: number }>((resolve) => {
        finish = resolve;
      });
      const { app, service } = fixture(() => completion);
      let responded = false;
      const response = Promise.resolve(app.request(path + query, { method: "POST" })).then(
        (value) => {
          responded = true;
          return value;
        },
      );
      try {
        await vi.waitFor(() => expect(service.recompute).toHaveBeenCalledOnce());
        await new Promise<void>((resolve) => setImmediate(resolve));
        expect(responded).toBe(false);
        expect(service.request).not.toHaveBeenCalled();
        finish({ scanned: 51, touched: 17 });
        const result = await response;
        expect(result.status).toBe(200);
        expect(await result.json()).toEqual({
          scanned: 51,
          touched: 17,
          duration_ms: expect.any(Number),
        });
      } finally {
        finish({ scanned: 51, touched: 17 });
        await response;
      }
    },
  );

  test("explicit background opt-in acknowledges without waiting for repair", async () => {
    const { app, service } = fixture(() => new Promise(() => undefined));
    const result = await app.request(path + "?background=true", { method: "POST" });
    expect(result.status).toBe(202);
    expect(await result.json()).toEqual({ status: "pending" });
    expect(service.request).toHaveBeenCalledOnce();
    expect(service.recompute).not.toHaveBeenCalled();
  });
});
