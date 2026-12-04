// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The boundary arithmetic both Quo sources walk their lists with. Quo lists
 * texts and calls newest first, filtered by a `createdAt` range, so each
 * source reads everything newer than a watermark in a newest-first walk and
 * remembers, at each instant it stops on, the ids it already emitted in that
 * millisecond.
 */

import type { Boundary, Recent } from "./state.js";

export function iso(ms: number): string {
  return new Date(ms).toISOString();
}

/** The entries within `overlapMs` below `top`, once each, in their first order. */
export function within(recent: Recent, top: Boundary | undefined, overlapMs: number): Recent {
  if (!top) return [];
  const from = Date.parse(top.at) - overlapMs;
  const seen = new Set<string>();
  return recent.filter((r) => {
    if (Date.parse(r.at) < from || seen.has(r.id)) return false;
    seen.add(r.id);
    return true;
  });
}

/** Move a boundary to `ms` if it is further in `beyond`'s direction, or add the id at a tie. */
export function extend(
  boundary: Boundary | undefined,
  ms: number,
  id: string,
  beyond: (a: number, b: number) => boolean,
): Boundary {
  if (!boundary) return { at: iso(ms), ids: [id] };
  const at = Date.parse(boundary.at);
  if (beyond(ms, at)) return { at: iso(ms), ids: [id] };
  if (ms === at && !boundary.ids.includes(id))
    return { at: boundary.at, ids: [...boundary.ids, id] };
  return boundary;
}

/** The newer of the watermark and a completed walk's top, merging ids at a shared instant. */
export function advance(
  watermark: Boundary | undefined,
  top: Boundary | undefined,
): Boundary | undefined {
  if (!top) return watermark;
  if (!watermark) return top;
  const a = Date.parse(watermark.at);
  const b = Date.parse(top.at);
  if (b > a) return top;
  if (b < a) return watermark;
  return { at: watermark.at, ids: [...new Set([...watermark.ids, ...top.ids])] };
}
