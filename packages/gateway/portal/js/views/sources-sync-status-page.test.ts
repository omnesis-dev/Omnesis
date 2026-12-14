// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { readFileSync } from "node:fs";
import { afterEach, expect, test, vi } from "vitest";
// @ts-expect-error — portal modules are plain JS.
import { getAdminSyncStatus } from "../api.js";
// @ts-expect-error — portal modules are plain JS.
import { buildMemberLines } from "./sources.js";

afterEach(() => {
  vi.unstubAllGlobals();
});

test("the gateway sync status page keeps notices on the reporting device", async () => {
  const body = readFileSync(
    new URL("../../../../../wire-fixtures/sync-status-page.json", import.meta.url),
    "utf8",
  );
  const fetchPage = vi.fn(
    async () => new Response(body, { headers: { "Content-Type": "application/json" } }),
  );
  vi.stubGlobal("fetch", fetchPage);
  const page = await getAdminSyncStatus();
  expect(fetchPage).toHaveBeenCalledExactlyOnceWith(
    "/admin/sync/status",
    expect.objectContaining({ method: "GET" }),
  );
  expect(page.pageInfo).toEqual({ hasMore: false, limit: 1 });
  expect(page.items).toHaveLength(1);
  const [status] = page.items;
  expect(status.sourceId).toBe("fixture:demo");
  expect(status.state).toBe("error");
  expect(status.notices).toBeUndefined();
  expect(status.members).toHaveLength(2);

  // Source membership and the response can arrive in different orders.
  const [idle, failed] = buildMemberLines(
    { members: ["22222222-2222-4222-8222-222222222222", "11111111-1111-4111-8111-111111111111"] },
    new Map(),
    status,
    Date.parse("2030-01-01T00:00:00Z"),
  );
  expect(idle.notices).toMatchObject([
    {
      kind: "coverage-unknown",
      severity: "info",
      title: "Older history may be incomplete",
      detail: "The app deletes old notes on its own. Nothing needs doing.",
    },
  ]);
  expect(failed.tone).toBe("error");
  expect(failed.notices).toMatchObject([
    {
      kind: "error",
      severity: "error",
      title: "The last sync failed",
      detail: "store locked",
      steps: ["It is retried on the next sync."],
      since: "2023-11-14T22:13:20.000Z",
    },
  ]);
});
