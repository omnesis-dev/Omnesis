// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { lookup } from "../internal/lookup.js";
import { durationMs, parseDuration } from "./duration.js";
import { instantMs } from "./instant.js";
import type { WatchNode } from "../dsl/schema.js";

type Until = NonNullable<Extract<WatchNode, { type: "stateful.wait" }>["until"]>;

/** Signed elapsed time, shared by validation and execution. */
export function waitOffsetMs(until: Until): number | null {
  if (until.before !== undefined && until.after !== undefined) return null;
  const offset = until.before ?? until.after;
  if (offset === undefined) return 0;
  const duration = parseDuration(offset);
  if (!duration || duration.unit === "business_days") return null;
  const ms = durationMs(duration);
  if (!Number.isSafeInteger(ms) || ms <= 0) return null;
  return until.before !== undefined ? -ms : ms;
}

/** A timer must survive the round trip through a four-digit ISO journal instant. */
export function waitDueMs(until: Until, payload: Readonly<Record<string, unknown>>): number | null {
  const name = until.timestamp.slice(1);
  const instant = instantMs(lookup(payload, name));
  if (instant === null) return null;
  const offset = waitOffsetMs(until);
  if (offset === null) return null;
  const due = instant + offset;
  const year = new Date(due).getUTCFullYear();
  return year >= 0 && year <= 9999 ? due : null;
}
