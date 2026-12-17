// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { z } from "zod";

const instant = z.union([
  z.iso.datetime({ offset: true }),
  z.iso.datetime({ offset: true, precision: -1 }),
]);

/**
 * Parse evidence at the runtime's millisecond resolution. Check the calendar
 * date in the supplied zone before converting it. Date.parse alone normalizes
 * 30 February, while comparing the resulting UTC date with the local one
 * would reject valid instants either side of midnight.
 */
export function instantMs(value: unknown): number | null {
  // YYYY-MM-DDTHH:mm:ss.fffffffff+hh:mm is the longest journal spelling.
  if (typeof value !== "string" || value.length > 35 || !instant.safeParse(value).success)
    return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}
