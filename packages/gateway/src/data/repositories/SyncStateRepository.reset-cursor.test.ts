// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { randomUUID } from "node:crypto";
import { unlinkSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, beforeEach, expect, test } from "vitest";
import { createFreshTestDatabase } from "../../testing/fresh-database.js";
import {
  bumpWipeEpoch,
  getRetainedSyncCursor,
  getSyncState,
  getWipeEpoch,
  resetMemberCursor,
  resetSiblingMemberCursors,
  resetAllMemberCursors,
  resetSourceCursors,
  setSyncState,
} from "./SyncStateRepository.js";
import type { createDatabase } from "../../db.js";

let path: string;
let db: ReturnType<typeof createDatabase>;
const sourceId = "fixture-files:archive";
const legacy = { files: { "fictional-agenda.pdf": { id: "stable-fictional-record" } } };

beforeEach(() => {
  path = join(tmpdir(), `omnesis-retained-cursor-${randomUUID()}.db`);
  db = createFreshTestDatabase(path);
});
afterEach(() => {
  db.close();
  for (const suffix of ["", "-wal", "-shm", "-journal"]) {
    try {
      unlinkSync(path + suffix);
    } catch {
      /* SQLite may remove its sidecars itself. */
    }
  }
});

// SELECT * lets the baseline prove missing retention rather than failing to
// prepare a query against the new column before its migration exists.
function archived(id = sourceId, row = ""): string | null {
  return (
    db
      .prepare<[string, string], { reset_cursor?: string | null }>(
        "SELECT * FROM sync_state WHERE source_id=? AND device_id=?",
      )
      .get(id, row)?.reset_cursor ?? null
  );
}

function save(cursor: Record<string, unknown>, row = "", id = sourceId): void {
  expect(
    setSyncState(db, id, cursor, undefined, undefined, false, getWipeEpoch(db, id, row), row),
  ).toBe(true);
}

test("paused or offline shared-source resets retain one original cursor through repeated empty resets", () => {
  save(legacy);
  resetSourceCursors(db, sourceId, false);
  resetSourceCursors(db, sourceId, false);
  expect(getSyncState(db, sourceId)).toMatchObject({ cursor: "{}", last_synced_at: null });
  expect(archived()).toBe(JSON.stringify(legacy));
  expect(getWipeEpoch(db, sourceId)).toBe(2);
});

test("a member reset archives only its own row, without changing siblings or another source", () => {
  save({ shared: true });
  save(legacy, "device-a");
  save({ sibling: true }, "device-b");
  save({ another: true }, "device-a", "fixture-files:other");
  resetMemberCursor(db, sourceId, "device-a");
  resetMemberCursor(db, sourceId, "device-a");
  expect(archived(sourceId, "device-a")).toBe(JSON.stringify(legacy));
  expect(archived()).toBeNull();
  expect(archived(sourceId, "device-b")).toBeNull();
  expect(getSyncState(db, sourceId, "device-b")?.cursor).toBe('{"sibling":true}');
  expect(getSyncState(db, "fixture-files:other", "device-a")?.cursor).toBe('{"another":true}');
});

test("a committed replacement clears the retained cursor and a later reset retains only its replacement", () => {
  save(legacy);
  resetSourceCursors(db, sourceId, false);
  expect(archived()).toBe(JSON.stringify(legacy));
  save({ next: "committed" });
  expect(archived()).toBeNull();
  resetSourceCursors(db, sourceId, false);
  expect(archived()).toBe('{"next":"committed"}');
});

test.each(["same", "changed"])(
  "explicit compatibility stamp updates invalidate retained cursors (%s values)",
  (mode) => {
    save(legacy);
    // Model a legacy cursor whose compatibility stamp was never populated.
    db.prepare(
      "UPDATE sync_state SET minimum_gateway_version=0,cursor_compat_keys='' WHERE source_id=?",
    ).run(sourceId);
    resetSourceCursors(db, sourceId, false);
    expect(archived()).toBe(JSON.stringify(legacy));
    db.prepare(
      "UPDATE sync_state SET minimum_gateway_version=?,cursor_compat_keys=? WHERE source_id=?",
    ).run(mode === "same" ? 0 : 1, mode === "same" ? "" : "fixture-key", sourceId);
    expect(archived()).toBe("null");
    expect(() => getRetainedSyncCursor(db, sourceId)).toThrow("Retained sync cursor is invalid");
  },
);

test("a from-scratch member reset clears active and retained cursors but preserves metadata and siblings", () => {
  expect(
    setSyncState(
      db,
      sourceId,
      legacy,
      { label: "Fictional archive" },
      undefined,
      false,
      0,
      "device-a",
    ),
  ).toBe(true);
  save({ sibling: true }, "device-b");
  resetMemberCursor(db, sourceId, "device-a");
  expect(archived(sourceId, "device-a")).toBe(JSON.stringify(legacy));
  resetMemberCursor(db, sourceId, "device-a", false);
  expect(archived(sourceId, "device-a")).toBeNull();
  expect(getSyncState(db, sourceId, "device-a")).toMatchObject({
    cursor: "{}",
    label: "Fictional archive",
    last_synced_at: null,
  });
  expect(getSyncState(db, sourceId, "device-b")?.cursor).toBe('{"sibling":true}');
});

test("the retained cursor reader returns only the requested source and member", () => {
  save(legacy, "device-a");
  resetMemberCursor(db, sourceId, "device-a");
  expect(getRetainedSyncCursor(db, sourceId, "device-a")).toEqual(legacy);
  expect(getRetainedSyncCursor(db, sourceId, "device-b")).toBeNull();
  expect(getRetainedSyncCursor(db, "fixture-files:other", "device-a")).toBeNull();
});

test.each(["", "not-json", "[]", "42", '"text"'])(
  "corrupt retained identity state fails closed (%s)",
  (raw) => {
    save(legacy);
    db.prepare("UPDATE sync_state SET reset_cursor=? WHERE source_id=?").run(raw, sourceId);
    expect(() => getRetainedSyncCursor(db, sourceId)).toThrow("Retained sync cursor is invalid");
  },
);

test("a stale attempt cannot clear a retained seed before its replacement commits", () => {
  save(legacy);
  const staleEpoch = getWipeEpoch(db, sourceId);
  resetSourceCursors(db, sourceId, false);
  expect(setSyncState(db, sourceId, { stale: true }, undefined, undefined, false, staleEpoch)).toBe(
    false,
  );
  expect(getRetainedSyncCursor(db, sourceId)).toEqual(legacy);
});

function registerMembers() {
  db.exec(`INSERT INTO devices(id,name,kind,paired_at) VALUES('device-a','Fictional north','collector',1),('device-b','Fictional south','collector',1);
    INSERT INTO sources(id,type,account_id,device_id,multi_device_mode,created_at,updated_at)
      VALUES('fixture-files:archive','fixture-files','archive','device-a','replicated',1,1);
    INSERT INTO source_devices(source_id,device_id,added_at) VALUES('fixture-files:archive','device-a',1),('fixture-files:archive','device-b',1)`);
}

test("a shared cursor wipe creates only the shared epoch", () => {
  registerMembers();
  db.prepare("UPDATE sources SET multi_device_mode = 'handoff' WHERE id = ?").run(sourceId);
  bumpWipeEpoch(db, sourceId);
  expect(getWipeEpoch(db, sourceId)).toBe(1);
  expect(getWipeEpoch(db, sourceId, "device-a")).toBe(0);
  expect(getWipeEpoch(db, sourceId, "device-b")).toBe(0);
});

test("a whole-source wipe fences even members that have never claimed an epoch", () => {
  registerMembers();
  for (const device of ["device-a", "device-b"]) {
    expect(getWipeEpoch(db, sourceId, device)).toBe(0);
  }
  bumpWipeEpoch(db, sourceId);
  for (const device of ["device-a", "device-b"]) {
    expect(setSyncState(db, sourceId, legacy, undefined, undefined, false, 0, device)).toBe(false);
    expect(getSyncState(db, sourceId, device)).toBeFalsy();
    save({ fresh: true }, device);
  }
});

test("automatic sibling and all-member resets retain only the corresponding cursor rows", () => {
  registerMembers();
  save(legacy, "device-a");
  save({ sibling: true }, "device-b");
  resetSiblingMemberCursors(db, sourceId, "device-a");
  expect(getRetainedSyncCursor(db, sourceId, "device-a")).toBeNull();
  expect(getRetainedSyncCursor(db, sourceId, "device-b")).toEqual({ sibling: true });
  resetAllMemberCursors(db, sourceId);
  expect(getRetainedSyncCursor(db, sourceId, "device-a")).toEqual(legacy);
  expect(getRetainedSyncCursor(db, sourceId, "device-b")).toEqual({ sibling: true });
});

test("a successful cursor commit clears a compatibility invalidation marker", () => {
  save(legacy);
  resetSourceCursors(db, sourceId, false);
  db.prepare(
    "UPDATE sync_state SET minimum_gateway_version=minimum_gateway_version WHERE source_id=?",
  ).run(sourceId);
  expect(() => getRetainedSyncCursor(db, sourceId)).toThrow("Retained sync cursor is invalid");
  save({ replacement: true });
  expect(archived()).toBeNull();
  expect(getRetainedSyncCursor(db, sourceId)).toBeNull();
});
