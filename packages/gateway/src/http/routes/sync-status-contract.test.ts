// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { readFileSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { expect, test, vi } from "vitest";
import { DeviceId, SourceId, SCOPE_ADMIN, SCOPE_READ } from "@omnesis/types";
import { createDevice } from "../../data/repositories/DeviceRepository.js";
import { createToken } from "../../data/repositories/TokenRepository.js";
import { createServer } from "../../server.js";
import { SyncStatusRegistry } from "../../sync-status.js";
import { createFreshTestDatabase } from "../../testing/fresh-database.js";

// The registry stamps receipt time. Keep the clock deterministic only during seeding.
function memberReports(): SyncStatusRegistry {
  const syncStatus = new SyncStatusRegistry();
  const sourceId = SourceId("fixture:demo");
  const first = DeviceId("11111111-1111-4111-8111-111111111111");
  const clock = vi.spyOn(Date, "now").mockReturnValue(1699999999000);
  try {
    syncStatus.update({ sourceId, deviceId: first, state: "syncing", lastUpdated: Date.now() });
    syncStatus.update({
      sourceId,
      deviceId: DeviceId("22222222-2222-4222-8222-222222222222"),
      state: "completed",
      unitName: "notes",
      coverage: "unknown",
      coverageDetail: "The app deletes old notes on its own",
      lastUpdated: Date.now(),
    });

    clock.mockReturnValue(1700000000000);
    syncStatus.update({
      sourceId,
      deviceId: first,
      state: "error",
      errorMessage: "store locked",
      lastUpdated: Date.now(),
    });
    return syncStatus;
  } finally {
    clock.mockRestore();
  }
}

// v0.7.0 through v0.9.0 already used this exact GET and Page<SourceSyncStatus>
// (ios/Sources/Omnesis/Transport/AdminClient.swift, listSyncStatuses).
// The fixture also covers current clients' member notices.
test("GET /admin/sync/status serves the native clients' member notices and page envelope", async () => {
  const dir = mkdtempSync(join(tmpdir(), "omnesis-sync-status-"));
  const db = createFreshTestDatabase(join(dir, "gateway.db"));
  try {
    const device = createDevice(db, { name: "Fixture client", kind: "cli" });
    const app = createServer(db, undefined, { syncStatus: memberReports() });
    const getStatus = (token: string) =>
      app.request("/admin/sync/status", { headers: { Authorization: `Bearer ${token}` } });
    expect((await getStatus(createToken(db, device.id, [SCOPE_READ]).token)).status).toBe(403);
    const response = await getStatus(createToken(db, device.id, [SCOPE_ADMIN]).token);
    expect(response.status).toBe(200);
    const fixture = JSON.parse(
      readFileSync(
        join(import.meta.dirname, "../../../../../wire-fixtures/sync-status-page.json"),
        "utf8",
      ),
    );
    // New fields are fine. Removing a field consumed by a client is not.
    expect(await response.json()).toMatchObject(fixture);
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
