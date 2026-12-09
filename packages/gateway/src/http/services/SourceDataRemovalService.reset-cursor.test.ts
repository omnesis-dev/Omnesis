// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { randomUUID } from "node:crypto";
import { unlinkSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, beforeEach, expect, test } from "vitest";
import { createFreshTestDatabase } from "../../testing/fresh-database.js";
import { directWriteGate } from "../../write-gate.js";
import {
  getSyncState,
  getRetainedSyncCursor,
  resetMemberCursor,
  setSyncState,
} from "../../data/repositories/SyncStateRepository.js";
import { SourceDataRemovalService } from "./SourceDataRemovalService.js";
import type { createDatabase } from "../../db.js";

let path: string;
let db: ReturnType<typeof createDatabase>;
const source = "fixture-files:archive";
beforeEach(() => {
  path = join(tmpdir(), `omnesis-stream-reset-${randomUUID()}.db`);
  db = createFreshTestDatabase(path);
  setSyncState(
    db,
    source,
    { legacy: true },
    { label: "Fictional files" },
    undefined,
    false,
    0,
    "device-a",
  );
  setSyncState(db, source, { sibling: true }, undefined, undefined, false, 0, "device-b");
  resetMemberCursor(db, source, "device-a");
});
afterEach(() => {
  db.close();
  for (const suffix of ["", "-wal", "-shm", "-journal"]) {
    try {
      unlinkSync(path + suffix);
    } catch {
      /* Sidecars may already be gone. */
    }
  }
});

test.each([false, true])(
  "stream removal clears retained cursor only when resetCursor is requested (%s)",
  async (resetCursor) => {
    const removal = new SourceDataRemovalService({
      db,
      writeGate: directWriteGate(db),
      cascadeCognitionFor: () => Promise.resolve(),
    });
    await removal.deleteStream(source, "device-a", { resetCursor });
    expect(getRetainedSyncCursor(db, source, "device-a")).toEqual(
      resetCursor ? null : { legacy: true },
    );
    expect(getSyncState(db, source, "device-a")).toMatchObject({
      cursor: "{}",
      label: "Fictional files",
    });
    expect(getSyncState(db, source, "device-b")?.cursor).toBe('{"sibling":true}');
  },
);
