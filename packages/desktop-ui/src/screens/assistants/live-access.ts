// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { readAccess, type Access } from "./access.js";
import { Loaded } from "./shared.js";
import type { App } from "../../app/app.js";

const PENDING_MS = 5_000;
const IDLE_ROUNDS = 6;

/** Who may use the library and how, read again as it changes: often while a sign-in finishes. */
export class LiveAccess extends Loaded<Access> {
  constructor(app: App, fallback = "Your assistants could not be loaded.") {
    const { api, approvals } = app.library;
    super("access-failure", fallback, () => readAccess(api));
    let round = 0;
    this.every(PENDING_MS, async () => {
      const finishing = this.value?.connections.some(({ state }) => state === "pending");
      if (round++ % IDLE_ROUNDS === 0 || finishing) await this.load();
    });
    let waiting = approvals.of("connection").length;
    this.own(
      approvals.subscribe(() => {
        const now = approvals.of("connection").length;
        if (now === waiting) return;
        waiting = now;
        void this.load();
      }),
    );
  }
}
