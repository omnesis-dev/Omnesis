// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

type ContentHost = Record<string, (() => boolean) | undefined>;

/**
 * Registration and update recovery can race; keep one live controller per
 * world. `marker` names the controller, since every content script of this
 * extension shares one world.
 */
export function bootstrapContent(
  scope: object,
  runtime: { readonly id?: string },
  start: () => void,
  marker = "__omnesisCaptureAliveV1",
): void {
  const host = scope as ContentHost;
  try {
    if (host[marker]?.()) return;
  } catch {
    // A previous extension generation has lost its Chrome context. Its existing
    // content-script guards tear it down; it cannot hand off further captures.
  }
  host[marker] = () => runtime.id !== undefined;
  try {
    start();
  } catch (error) {
    delete host[marker];
    throw error;
  }
}
