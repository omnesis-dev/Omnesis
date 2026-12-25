// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import type { Logger } from "@omnesis/core";
import type { StartupManager } from "./manager.js";

/** How long startup runs before it says what it is still doing, and how often it repeats. */
export const SLOW_STARTUP_REPORT_MS = 20_000;

/**
 * While the gateway is still starting, log every `everyMs` which startup steps
 * are running and which marked asynchronous work is in flight, so a startup
 * that waits on something that never answers names it. A main thread that is
 * blocked outright cannot run this; the stall watchdog names that case.
 * Stops by itself once startup is ready, failed or stopping.
 */
export function reportSlowStartup(opts: {
  startup: Pick<StartupManager, "snapshot">;
  inFlight: () => string[];
  log: Pick<Logger, "info">;
  everyMs?: number;
  now?: () => number;
}): () => void {
  const now = opts.now ?? Date.now;
  const timer = setInterval(() => {
    const snapshot = opts.startup.snapshot();
    if (snapshot.state !== "starting") {
      clearInterval(timer);
      return;
    }
    const at = now();
    const seconds = (from: number) => `${Math.round((at - from) / 1000)}s`;
    const running = snapshot.steps
      .filter((step) => step.state === "running")
      .map((step) => `${step.id} for ${seconds(step.startedAt ?? snapshot.startedAt)}`);
    const inFlight = opts.inFlight();
    opts.log.info(
      `Startup still running after ${seconds(snapshot.startedAt)}: ` +
        (running.length > 0 ? running.join(", ") : "between steps") +
        (inFlight.length > 0 ? `; waiting on ${inFlight.join(", ")}` : ""),
    );
  }, opts.everyMs ?? SLOW_STARTUP_REPORT_MS);
  timer.unref();
  return () => clearInterval(timer);
}
