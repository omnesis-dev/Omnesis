// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { z } from "zod";
import type { App } from "../app/app.js";

const EXPLAINED = "closingExplained";
const NOTICE = "omnesis.closed";

/**
 * Closing the window leaves Omnesis collecting, which nothing on the screen shows. The owner is told
 * the first time, and never again on this computer.
 */
export function explainClosing(app: App): void {
  const { runtime, preferences, session } = app;
  runtime.on("visibility", (visible) => {
    if (visible || !session.library || preferences.get(EXPLAINED, z.boolean(), false)) return;
    preferences.set(EXPLAINED, true);
    app.run(
      app.call("notify", {
        notification: {
          id: NOTICE,
          title: "Omnesis is still running",
          body: app.showsTray
            ? "It keeps working with its window closed. To quit, use its icon in the system tray."
            : "It keeps working with its window closed. Open Omnesis again to return to it.",
        },
      }),
    );
  });
  runtime.on("notification", (id) => {
    if (id === NOTICE) app.present();
  });
}
