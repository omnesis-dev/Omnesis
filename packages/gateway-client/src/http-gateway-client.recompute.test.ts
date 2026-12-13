// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { afterEach, expect, test, vi } from "vitest";
import { HttpGatewayClient } from "./http-gateway-client.js";

afterEach(() => vi.unstubAllGlobals());

test("SDK default retains the legacy completion request", async () => {
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValue(Response.json({ scanned: 7, touched: 3, duration_ms: 1 }));
  vi.stubGlobal("fetch", fetch);
  const client = new HttpGatewayClient("http://127.0.0.1:17601", "invented-token");
  await expect(client.recomputeSourceUrls()).resolves.toBeUndefined();
  expect(fetch.mock.calls[0]?.[0]).toBe(
    "http://127.0.0.1:17601/admin/url-canonicalizers/recompute-source-urls",
  );
});

test.each([200, 202])("background opt-in accepts gateway HTTP %i", async (status) => {
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValue(
      Response.json(
        status === 200 ? { scanned: 7, touched: 3, duration_ms: 1 } : { status: "pending" },
        { status },
      ),
    );
  vi.stubGlobal("fetch", fetch);
  const client = new HttpGatewayClient("http://127.0.0.1:17601", "invented-token");
  await expect(client.recomputeSourceUrls({ background: true })).resolves.toBeUndefined();
  expect(fetch.mock.calls[0]?.[0]).toBe(
    "http://127.0.0.1:17601/admin/url-canonicalizers/recompute-source-urls?background=true",
  );
});
