// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import type { DesktopProtocolContext } from "./protocol.js";

/** The stages of preparing a library on this Mac, in the order they run. */
export type DesktopSetupStep = "install" | "background" | "start" | "search";

export interface DesktopSetupProgress {
  /** Marks `step` as the one running now; every step listed before it is finished. */
  step(step: DesktopSetupStep): void;
  end(): void;
}

/**
 * Shows the app which stage of setup is running, as a `setupProgress` interaction the app displays
 * without answering. A home library also gets search ready; a joined Mac stops once started.
 */
export function desktopSetupProgress(
  context: DesktopProtocolContext,
  mode: "home" | "joined",
): DesktopSetupProgress {
  const steps: DesktopSetupStep[] =
    mode === "home"
      ? ["install", "background", "start", "search"]
      : ["install", "background", "start"];
  let shown: ReturnType<DesktopProtocolContext["interactions"]["show"]> | undefined;
  return {
    step(step) {
      const payload = { mode, steps, step };
      if (shown) shown.update(payload);
      else shown = context.interactions.show("setupProgress", payload, context.signal);
    },
    end() {
      shown?.end();
    },
  };
}
