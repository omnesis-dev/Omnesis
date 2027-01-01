// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

type CheckpointIssue =
  | "synthesis"
  | "version"
  | "channel"
  | "original"
  | "library"
  | "document"
  | "projection"
  | "duplicate-projection"
  | "visibility"
  | "node"
  | "missing-node"
  | "page-projection"
  | "loop-count"
  | "loop-state"
  | "loop-evidence"
  | "loop-history"
  | "loop-missing"
  | "loop-title"
  | "loop-content"
  | "root";

type Phase =
  | "capture"
  | "writer"
  | "raw-start"
  | "raw-intake"
  | "raw-freeze"
  | "raw-stop"
  | "writer-checkpoint"
  | "raw-checkpoint"
  | `checkpoint-${CheckpointIssue}`
  | "fork-restart"
  | "fork-parked"
  | "fork-history"
  | "fork-open"
  | "fork-index"
  | "fork-roster"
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

export function checkpointFailure(issue: CheckpointIssue): Error {
  return new Stopped(`checkpoint-${issue}`);
}

export function stoppedPhase(error: unknown) {
  return error instanceof Stopped ? error.phase : undefined;
}

export async function transferPhase<T>(phase: Phase, run: () => T | Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    throw error instanceof Stopped ? error : new Stopped(phase);
  }
}

export function transferFailure(error: unknown): string {
  return "Transfer stopped at " + (stoppedPhase(error) ?? "setup");
}
