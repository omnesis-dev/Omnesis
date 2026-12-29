// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Signing a device in ended without a fault: it took too long, somebody declined it, or this
 * computer's clock is too far off for the relay's times to mean anything.
 */
export class DeviceSignInEnded extends Error {
  constructor(
    readonly reason: "expired" | "denied" | "clock",
    message: string,
  ) {
    super(message);
  }
}

/** Ends a sign-in after its lifetime, with the reason its owner is told. The timer keeps nothing alive. */
export function signInLifetime(milliseconds: number, message: string): AbortSignal {
  const lifetime = new AbortController();
  setTimeout(() => lifetime.abort(new DeviceSignInEnded("expired", message)), milliseconds).unref();
  return lifetime.signal;
}
