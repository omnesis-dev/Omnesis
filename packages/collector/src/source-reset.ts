// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Telling a source that it starts over.
 *
 * A source that keeps a store of its own marks everything in it to be read and
 * written again when it hears `onResync`. The dispatcher tells one that is
 * running when the owner asks. One that was offline then only finds its cursor
 * gone at its next sync, so a run that starts with no cursor tells it too,
 * unless it was told already and no page has been written since.
 */

import { createLogger, toErrorMessage } from "@omnesis/core";
import type { RegisteredSource } from "./sync-engine-types.js";

const log = createLogger("collector:sync");

/** Instances told to start over whose first page has not been written yet. */
const told = new WeakSet<RegisteredSource["instance"]>();

/** Tell a source it starts over. A failure is logged and the sync goes on. */
export function resetSource(source: RegisteredSource): void {
  told.add(source.instance);
  try {
    source.instance.onResync?.();
  } catch (error) {
    log.warn(`onResync() failed for ${source.id}: ${toErrorMessage(error)}`);
  }
}

/** A run begins with no cursor: tell the source unless it knows. */
export function resetSourceOnce(source: RegisteredSource): void {
  if (!told.has(source.instance)) resetSource(source);
}

/** A page of the source was written: a later missing cursor is a new start. */
export function sourcePageWritten(source: RegisteredSource): void {
  told.delete(source.instance);
}
