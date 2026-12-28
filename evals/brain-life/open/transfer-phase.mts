// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

type Phase =
  | "capture"
  | "writer"
  | "raw-start"
  | "raw-intake"
  | "raw-freeze"
  | "raw-stop"
  | "readers"
  | "seal"
  | "review"
  | "report";

// The harness can attach gateway logs and stderr to startup and HTTP errors.
// Keep only a locally assigned phase, including across nested cleanup paths.
class Stopped extends Error {
  readonly phase: Phase;
  constructor(phase: Phase) {
    super("Transfer stopped at " + phase);
    this.phase = phase;
  }
}

export async function transferPhase<T>(phase: Phase, run: () => T | Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    throw error instanceof Stopped ? error : new Stopped(phase);
  }
}

export function transferFailure(error: unknown): string {
  return "Transfer stopped at " + (error instanceof Stopped ? error.phase : "setup");
}
