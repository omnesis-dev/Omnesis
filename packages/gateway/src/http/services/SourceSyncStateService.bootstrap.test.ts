// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { afterAll, afterEach, expect, test } from "vitest";
import { createDatabase, getWipeEpoch, resetMemberCursor, setSyncState } from "../../db.js";
import { directWriteGate } from "../../write-gate.js";
import { SourceSyncStateService } from "./SourceSyncStateService.js";
import type { SyncCursor } from "@omnesis/source-sdk";

const db = createDatabase(":memory:");
const source = "fictional-files:local";
const service = new SourceSyncStateService({ db, writeGate: directWriteGate(db) });
afterEach(() => db.exec("DELETE FROM sync_state; DELETE FROM source_wipe_epoch"));
afterAll(() => db.close());

function save(row: string, cursor: SyncCursor): void {
  expect(
    setSyncState(
      db,
      source,
      cursor,
      undefined,
      undefined,
      false,
      getWipeEpoch(db, source, row),
      row,
    ),
  ).toBe(true);
}

test("retained identities remain available while the authoritative cursor requires a bootstrap", () => {
  const cursor = { version: 1, identities: { plan: "file:fictional-plan" } };
  save("device-a", cursor);
  resetMemberCursor(db, source, "device-a");
  resetMemberCursor(db, source, "device-a");
  expect(service.getState(source, "device-a")).toMatchObject({
    cursor: "{}",
    last_synced_at: null,
  });
  expect(service.getBootstrapState(source, "device-a")).toEqual(cursor);
  expect(service.getBootstrapState(source, "device-b")).toBeNull();
});

test("an existing empty member row never adopts a shared row's retained identity state", () => {
  save("", { identity: "shared-fixture" });
  resetMemberCursor(db, source, "");
  expect(service.getBootstrapState(source, "device-a")).toEqual({ identity: "shared-fixture" });
  resetMemberCursor(db, source, "device-a");
  expect(service.getBootstrapState(source, "device-a")).toBeNull();
});

test("a newly committed state takes precedence and retires the reset archive", () => {
  save("device-a", { identity: "old-fixture" });
  resetMemberCursor(db, source, "device-a");
  save("device-a", { identity: "current-fixture" });
  expect(service.getBootstrapState(source, "device-a")).toEqual({ identity: "current-fixture" });
  expect(
    db
      .prepare("SELECT reset_cursor FROM sync_state WHERE source_id=? AND device_id=?")
      .get(source, "device-a"),
  ).toEqual({ reset_cursor: null });
});

test("an invalidated identity seed is checked before accepting an empty active checkpoint", () => {
  save("device-a", { identity: "legacy-fixture" });
  db.prepare("UPDATE sync_state SET cursor='{}' WHERE source_id=? AND device_id=?").run(
    source,
    "device-a",
  );
  db.prepare("UPDATE sync_state SET reset_cursor='null' WHERE source_id=? AND device_id=?").run(
    source,
    "device-a",
  );
  expect(() => service.getBootstrapState(source, "device-a")).toThrow(
    "Retained sync cursor is invalid",
  );
});
