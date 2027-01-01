// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { setTimeout as delay } from "node:timers/promises";
import type Database from "better-sqlite3";

// The document index and people resolution advance independently. A restored
// image can be search-ready while backfillOnePerson is still committing one
// transaction per original. Match its work predicate before starting the
// reader clock. Never clear the backlog or extend a live dispatch deadline.
export async function waitForPeople(db: Database.Database, signal: AbortSignal) {
  const pending = db.prepare("SELECT 1 FROM documents WHERE people_resolved_at IS NULL LIMIT 1");
  for (;;) {
    signal.throwIfAborted();
    if (!pending.get()) return;
    await delay(100, undefined, { signal });
  }
}
