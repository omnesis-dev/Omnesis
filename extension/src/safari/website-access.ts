// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import type { SendNativeMessage } from "./native-bridge.js";

/**
 * Tells the app whether Safari lets the extension read every website its
 * manifest asks for. On a Mac the app's setup guide finishes its last step
 * from this report instead of waiting for a page to arrive. The background
 * reports on every wake and whenever Safari changes the extension's access;
 * the report carries a single boolean and nothing about any page.
 *
 * A host that does not know the message (the iPhone app) refuses it, which
 * changes nothing: a report that is not accepted is simply sent again on the
 * next wake or change.
 */
export interface WebsiteAccessDeps {
  /** `permissions.contains` for the given origins. */
  contains: (origins: string[]) => Promise<boolean>;
  send: SendNativeMessage;
  /** The host permissions the manifest declares. */
  origins: string[];
  timeoutMs?: number;
}

export interface WebsiteAccessReporter {
  /** Reads the current access and sends it unless the same answer was already accepted. */
  report(): Promise<void>;
}

const REPORT_TIMEOUT_MS = 5_000;

export function createWebsiteAccessReporter(deps: WebsiteAccessDeps): WebsiteAccessReporter {
  let accepted: boolean | null = null;
  let running: Promise<void> | null = null;

  async function once(): Promise<void> {
    if (deps.origins.length === 0) return;
    let allowed: boolean;
    try {
      allowed = await deps.contains(deps.origins);
    } catch {
      return;
    }
    if (allowed === accepted) return;
    const reply = await withTimeout(
      deps.send({ type: "access", websites: allowed }),
      deps.timeoutMs ?? REPORT_TIMEOUT_MS,
    );
    if (typeof reply === "object" && reply !== null && (reply as { ok?: unknown }).ok === true) {
      accepted = allowed;
    }
  }

  return {
    report() {
      // Overlapping events (a wake and a permission change together) share one read.
      running ??= once()
        .catch(() => undefined)
        .finally(() => {
          running = null;
        });
      return running;
    },
  };
}

function withTimeout(work: Promise<unknown>, timeoutMs: number): Promise<unknown> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), timeoutMs);
    work.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      () => {
        clearTimeout(timer);
        resolve(null);
      },
    );
  });
}
