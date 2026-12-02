// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * What this source persists between runs.
 *
 * Things Cloud's local replica (`main.sqlite`) is the user's actual task
 * list — every open and completed task a Mac has ever synced stays in it
 * until the user deletes it, and Things itself never rotates old rows out on
 * a schedule. A discarded cursor therefore costs a full re-read of that same
 * replica, not a gap Things Cloud can no longer fill: `onUnreadable:
 * "rebootstrap"` (the default) is correct.
 *
 * That re-read is also complete rather than merely cheap. Deletion here does
 * not depend on the cursor at all — every cycle whose page is not partial
 * (`!hasMore`) runs `enumerateSnapshot()` against the live database and
 * reports every current task id as `presentExternalIds`, so a rebootstrap's
 * final page reconciles the corpus exactly as a normal cycle would.
 *
 * Beyond the modification watermark the cursor carries two optional
 * mid-cycle progress fields, `cycleQueueTotal` and `cycleProcessed`. A cursor
 * without them decodes the same way. A non-numeric `cycleProcessed` is
 * dropped rather than rejected: it only feeds the progress bar, and rejecting
 * the cursor would force a full re-read. `version` stays at 1.
 */

import type { SourceStateSpec } from "@omnesis/source-sdk";
import type { ThingsSyncCursor } from "./types.js";

function isThingsSyncCursor(value: unknown): value is ThingsSyncCursor {
  if (!value || typeof value !== "object") return false;
  const c = value as Record<string, unknown>;
  if (typeof c.lastModifiedTimestamp !== "number") return false;
  if (c.cycleQueueTotal !== undefined && typeof c.cycleQueueTotal !== "number") return false;
  return true;
}

export const thingsStateSpec: SourceStateSpec<ThingsSyncCursor> = {
  version: 1,
  decode: (value) => {
    if (!isThingsSyncCursor(value)) return null;
    if (value.cycleProcessed === undefined || typeof value.cycleProcessed === "number") {
      return value;
    }
    const { cycleProcessed: _invalid, ...rest } = value;
    return rest;
  },
  onUnreadable: "rebootstrap",
};
