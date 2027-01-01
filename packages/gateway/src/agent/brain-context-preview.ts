// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { erasureGeneration, turnDeadline, type TurnContextReads } from "./turn-context.js";
import { prepareOrientation } from "./turn-orientation.js";
import type { LabEnabled } from "./lab-tools.js";
import type { OrientationPreview } from "../brain/knowledge/orientation-types.js";

export type BrainContextPreview =
  ({ status: "ready" } & OrientationPreview) | { status: "disabled" | "unavailable" | "empty" };

// The owner explicitly requested a fresh snapshot. Allow a queued reader
// to finish without extending the latency budget for an interactive turn.
const PREVIEW_DEADLINE_MS = 2_000;

/** The owner-only debug view uses chat's live admission checks without
 * constructing a session, reading the profile or opening any passages. */
export async function previewBrainContext(
  reads: TurnContextReads,
  enabled: LabEnabled,
  timeZone: string,
  signal: AbortSignal,
  active: () => boolean,
): Promise<BrainContextPreview> {
  const unavailable = { status: "unavailable" } as const;
  if (signal.aborted || !active()) return unavailable;
  const { stop, expired, clear } = turnDeadline(signal, PREVIEW_DEADLINE_MS);
  try {
    const source = reads.ownerOrientation;
    if (!source || !enabled("brain")) return { status: "disabled" };
    const generation = erasureGeneration(reads);
    if (generation < 0) return unavailable;
    const clock = reads.ownerClock ?? Date.now;
    const tasks = enabled("tasks");
    const view = await Promise.race([
      prepareOrientation(
        source,
        { preview: true, query: "", tasks, clock, timeZone },
        stop,
        signal,
        true,
        () =>
          active() &&
          enabled("brain") &&
          enabled("tasks") === tasks &&
          erasureGeneration(reads) === generation,
      ),
      expired,
    ]);
    const now = clock();
    if (stop.aborted || !view?.excerpts?.preview || !view.selected(now)) return unavailable;
    if (!view.excerpts.text) return { status: "empty" };
    if (!view.read(now)) return unavailable;
    return { status: "ready", ...view.excerpts.preview };
  } catch {
    // Errors from optional readers can contain private data.
    return unavailable;
  } finally {
    clear();
  }
}
