// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

/**
 * The error a harness throws when its spawned gateway never became ready.
 *
 * It says which of two things happened. A gateway that exited during boot is a
 * real failure with a cause worth chasing, so the message carries everything
 * the harness still holds about it: when it died, its pid (the name of its core
 * file when CI keeps one, see `scripts/ci/native-crash-stacks.sh`), and the end
 * of what it wrote. A gateway still running when the budget expired is the
 * harness giving up on a slow boot, and reads as a broken suite unless the
 * message says otherwise.
 */

/** How much of the gateway's own output a boot failure carries. */
export const GATEWAY_OUTPUT_TAIL_CHARS = 8_000;

/** Keeps the last `GATEWAY_OUTPUT_TAIL_CHARS` of a stream's output. */
export function outputTail(): { record: (chunk: Buffer | string) => void; text: () => string } {
  let tail = "";
  return {
    record: (chunk) => {
      tail = `${tail}${String(chunk)}`.slice(-GATEWAY_OUTPUT_TAIL_CHARS);
    },
    text: () => tail,
  };
}

export interface GatewayBootFailure {
  budgetMs: number;
  elapsedMs: number;
  pid: number | undefined;
  status: { exitCode: number | null; signalCode: string | null } | null;
  /** The gateway's stdout/stderr tail, as captured by the harness. */
  output?: string;
  /** Already formatted, for example `gatewayLogTail(...)`. */
  logTail?: string;
}

export function gatewayBootFailure(failure: GatewayBootFailure): Error {
  const { budgetMs, elapsedMs, pid, status } = failure;
  const budget = `the shared boot budget of ${budgetMs}ms in scripts/lib/gateway-boot-budget.json`;
  const who = pid === undefined ? "the gateway process" : `the gateway process (pid ${pid})`;
  const when = `(seen ${(elapsedMs / 1000).toFixed(1)}s after it was spawned)`;
  let message: string;
  if (status?.exitCode !== null && status?.exitCode !== undefined) {
    message = `The gateway never became ready: ${who} exited with code ${status.exitCode} ${when}, within ${budget}.`;
  } else if (status?.signalCode) {
    message = `The gateway never became ready: ${who} was killed by ${status.signalCode} ${when}, within ${budget}.`;
  } else {
    message = `The harness stopped waiting for the gateway after ${budgetMs}ms (${budget}): ${who} was still running — this is the harness giving up on a slow boot, not a gateway that failed.`;
  }
  const output = failure.output?.trim();
  if (output) message += `\n--- gateway output (last ${output.length} chars) ---\n${output}`;
  if (failure.logTail) message += failure.logTail;
  return new Error(message);
}
