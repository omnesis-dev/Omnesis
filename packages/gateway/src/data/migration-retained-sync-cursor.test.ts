// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { expect, test } from "vitest";
import SqliteDatabase from "better-sqlite3";
import { addRetainedSyncCursor } from "./migration-retained-sync-cursor.js";

test("the retained cursor migration preserves legacy state and is idempotent", () => {
  const db = new SqliteDatabase(":memory:");
  try {
    db.exec(`CREATE TABLE sync_state (
      source_id TEXT, device_id TEXT, cursor TEXT, label TEXT,
      minimum_gateway_version INTEGER, cursor_compat_keys TEXT,
      PRIMARY KEY(source_id,device_id)
    ); INSERT INTO sync_state VALUES('fixture:files','','{"legacy":true}','Fictional files',0,'')`);
    addRetainedSyncCursor(db);
    addRetainedSyncCursor(db);
    expect(db.prepare("SELECT cursor,label,reset_cursor FROM sync_state").get()).toEqual({
      cursor: '{"legacy":true}',
      label: "Fictional files",
      reset_cursor: null,
    });
    expect(
      db
        .prepare("SELECT count(*) FROM pragma_table_info('sync_state') WHERE name='reset_cursor'")
        .pluck()
        .get(),
    ).toBe(1);
    db.prepare("UPDATE sync_state SET reset_cursor=cursor,cursor='{}'").run();
    // An old runner explicitly resetting already-empty stamps must still revoke it.
    db.prepare("UPDATE sync_state SET minimum_gateway_version=0,cursor_compat_keys=''").run();
    expect(db.prepare("SELECT reset_cursor FROM sync_state").pluck().get()).toBe("null");
  } finally {
    db.close();
  }
});
