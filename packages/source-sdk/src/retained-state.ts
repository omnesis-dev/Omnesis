// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import {
  resolveSourceState,
  stateOf,
  type SourceState,
  type SourceStateSpec,
} from "./source-state.js";

/** The gateway is too old to keep a source's state across an in-place reset. */
export class RetainedStateUnsupportedError extends Error {
  override readonly name = "RetainedStateUnsupportedError";
}

/**
 * The state a source held before its cursor was reset in place, or undefined
 * when there is none that can be read.
 *
 * It says what the source already covered, never where to resume. A host or a
 * gateway without the facility answers undefined, so the source starts as a
 * new one does. Any other failure throws: starting without the state it could
 * have had would lose it for good, and the next sync asks again.
 */
export async function readRetainedState<S extends SourceState>(
  host: { readSyncState?: () => Promise<Record<string, unknown> | null> } | undefined,
  spec: SourceStateSpec<S>,
  sourceId: string,
): Promise<S | undefined> {
  if (!host?.readSyncState) return undefined;
  let saved: Record<string, unknown> | null;
  try {
    saved = await host.readSyncState();
  } catch (err) {
    if (err instanceof RetainedStateUnsupportedError) return undefined;
    throw err;
  }
  return stateOf(resolveSourceState(spec, saved, { sourceId }));
}

/**
 * Where a listing that bounds its past starts: `yearsBack` before now, or
 * `earlier` when the source already read from further back.
 *
 * A complete listing stands for everything the source holds, and what it
 * leaves out is taken for deleted. Its past edge therefore never advances.
 */
export function pastEdge(yearsBack: number, earlier: string | undefined, now = new Date()): Date {
  const edge = new Date(now);
  edge.setUTCFullYear(edge.getUTCFullYear() - yearsBack);
  const held = earlier === undefined ? NaN : Date.parse(earlier);
  return held < edge.getTime() ? new Date(held) : edge;
}
