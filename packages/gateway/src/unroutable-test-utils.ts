// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * Addresses a test host cannot connect to, and usually refuses at once. The
 * IPv6 discard prefix fails with ENETUNREACH on a host without an IPv6 route;
 * Linux refuses a TCP connect to a multicast group with ENETUNREACH whatever
 * its routing table holds. Callers bound each attempt with a timeout, so a host
 * that does route one of them still fails it, only later.
 */
export const UNROUTABLE_TARGETS = [
  { address: "100::1", family: 6 },
  { address: "224.0.0.1", family: 4 },
] as const;

/** Every process-level failure raised while `run` is in flight and shortly after. */
export async function processLevelFailures(run: () => Promise<unknown>): Promise<unknown[]> {
  const failures: unknown[] = [];
  const record = (error: unknown): void => {
    failures.push(error);
  };
  process.on("uncaughtException", record);
  process.on("unhandledRejection", record);
  try {
    await run();
    // A stray socket error is emitted a tick or two after the connect fails.
    await new Promise((resolve) => setTimeout(resolve, 50));
  } finally {
    process.off("uncaughtException", record);
    process.off("unhandledRejection", record);
  }
  return failures;
}
