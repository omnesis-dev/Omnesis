// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { afterEach, expect, it, vi } from "vitest";
import { SourceId } from "@omnesis/types";
import { HttpGatewayClient } from "./http-gateway-client.js";

afterEach(() => vi.unstubAllGlobals());
it("discovers source-container list state independently of filter sync-state metadata", async () => {
  const fetcher = vi.fn(async () =>
    Response.json({ fields: ["extra.folderIds"], digests: { "extra.folderIds": "digest" } }),
  );
  vi.stubGlobal("fetch", fetcher);
  const client = new HttpGatewayClient("http://127.0.0.1:17615", "synthetic-token");
  expect(await client.getSourceContainerListState(SourceId("filing:atlas"))).toEqual({
    fields: ["extra.folderIds"],
    digests: { "extra.folderIds": "digest" },
  });
  expect(fetcher).toHaveBeenCalledWith(
    "http://127.0.0.1:17615/sync-state/filing%3Aatlas/container-lists",
    expect.anything(),
  );
});
it("treats a gateway predating container-list discovery as unsupported", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json({ error: "Not found" }, { status: 404 })),
  );
  expect(
    await new HttpGatewayClient(
      "http://127.0.0.1:17615",
      "synthetic-token",
    ).getSourceContainerListState(SourceId("filing:atlas")),
  ).toBeUndefined();
});
it("does not accept an unreadable container-state response", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json({ fields: [null], digests: {} })),
  );
  expect(
    await new HttpGatewayClient(
      "http://127.0.0.1:17615",
      "synthetic-token",
    ).getSourceContainerListState(SourceId("filing:atlas")),
  ).toBeUndefined();
});
