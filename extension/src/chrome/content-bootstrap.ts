// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

interface ContentHost {
  __omnesisCaptureAliveV1?: () => boolean;
}

/** Registration and update recovery can race; keep one live controller per world. */
export function bootstrapContent(
  scope: object,
  runtime: { readonly id?: string },
  start: () => void,
): void {
  const host = scope as ContentHost;
  try {
    if (host.__omnesisCaptureAliveV1?.()) return;
  } catch {
    // A previous extension generation has lost its Chrome context. Its existing
    // content-script guards tear it down; it cannot hand off further captures.
  }
  host.__omnesisCaptureAliveV1 = () => runtime.id !== undefined;
  try {
    start();
  } catch (error) {
    delete host.__omnesisCaptureAliveV1;
    throw error;
  }
}
