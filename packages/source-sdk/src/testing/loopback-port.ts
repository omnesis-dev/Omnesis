// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { createServer } from "node:net";
import { AuthFailure } from "../auth-session.js";

/**
 * Where test callback ports come from: below every operating system's
 * ephemeral range (Linux starts at 32768, macOS and Windows at 49152), so the
 * kernel never hands one to an outbound connection or to a `listen(0)` while a
 * test is between choosing its port and the provider binding it, and above
 * the fixed ports local services conventionally use.
 */
const FIRST_PORT = 20_000;
const LAST_PORT = 32_000;
/** Ports tried before giving up on finding one nothing holds. */
const PROBE_ATTEMPTS = 50;
/** Sign-in setups tried before a lost port is reported as the failure it is. */
const SETUP_ATTEMPTS = 5;

function randomPort(): number {
  return FIRST_PORT + Math.floor(Math.random() * (LAST_PORT - FIRST_PORT + 1));
}

/**
 * Whether `port` can be bound on every local address.
 *
 * Probed on the unspecified address, the widest bind there is (dual-stack
 * where IPv6 is available), so a socket holding the port on any one address —
 * loopback, a LAN address, IPv6 — makes it unusable here too. A provider binds
 * a narrower address than this or the same one, never a wider one.
 */
function bindsEverywhere(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const probe = createServer();
    probe.once("error", () => resolve(false));
    probe.listen({ port }, () => probe.close(() => resolve(true)));
  });
}

/** A port outside the ephemeral range that nothing on this machine holds right now. */
export async function probeLoopbackCallbackPort(): Promise<number> {
  for (let attempt = 0; attempt < PROBE_ATTEMPTS; attempt++) {
    const port = randomPort();
    if (await bindsEverywhere(port)) return port;
  }
  throw new Error(
    `No free port between ${FIRST_PORT} and ${LAST_PORT} after ${PROBE_ATTEMPTS} tries`,
  );
}

/** Whether `err` is a provider reporting that its own listener could not take `port`. */
function lostThePort(err: unknown, port: number): boolean {
  return (
    err instanceof AuthFailure &&
    err.code === "local-conflict" &&
    err.message.includes(`Port ${port} is already in use`)
  );
}

/**
 * Run a sign-in whose loopback listener binds a port the test chose.
 *
 * A provider's redirect URI names its port before the provider binds it, so a
 * test cannot hand over a listener it already holds: there is always a gap
 * between the probe and the provider's own bind. The port comes from
 * {@link probeLoopbackCallbackPort}, outside the ephemeral range, so only a
 * process binding that exact number can take it in the gap. If one does, the
 * provider says so before it shows or asks anything — its listener is bound
 * first — and `setup` runs again on a fresh port.
 *
 * `setup` is the setup and the flow up to its outcome, never the assertions:
 * return what the test checks and assert on it afterwards, so a retry can only
 * ever repeat setup. Any other failure, and a port lost on every attempt, is
 * rethrown as it was.
 */
export async function withLoopbackCallbackPort<T>(setup: (port: number) => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    const port = await probeLoopbackCallbackPort();
    try {
      return await setup(port);
    } catch (err) {
      if (attempt < SETUP_ATTEMPTS && lostThePort(err, port)) continue;
      throw err;
    }
  }
}
