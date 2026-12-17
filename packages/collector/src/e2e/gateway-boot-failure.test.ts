// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { describe, expect, it } from "vitest";
import {
  GATEWAY_OUTPUT_TAIL_CHARS,
  gatewayBootFailure,
  outputTail,
} from "./gateway-boot-failure.js";

describe("gatewayBootFailure", () => {
  it("names a crash with its pid, when it was seen, and the gateway's own last words", () => {
    const error = gatewayBootFailure({
      budgetMs: 90_000,
      elapsedMs: 4_321,
      pid: 4242,
      status: { exitCode: null, signalCode: "SIGSEGV" },
      output: "WARN  [gateway] something went wrong\n",
      logTail: "\n--- gateway log (last 1 lines) ---\nWARN  [gateway] last log line",
    });
    expect(error.message).toContain(
      "the gateway process (pid 4242) was killed by SIGSEGV (seen 4.3s after it was spawned)",
    );
    expect(error.message).not.toContain("giving up on a slow boot");
    expect(error.message).toContain(
      "--- gateway output (last 36 chars) ---\nWARN  [gateway] something went wrong",
    );
    expect(error.message).toMatch(
      /--- gateway log \(last 1 lines\) ---\nWARN {2}\[gateway\] last log line$/,
    );
  });

  it("names a non-zero exit", () => {
    const error = gatewayBootFailure({
      budgetMs: 90_000,
      elapsedMs: 1_000,
      pid: 7,
      status: { exitCode: 1, signalCode: null },
    });
    expect(error.message).toContain("(pid 7) exited with code 1 (seen 1.0s after it was spawned)");
    expect(error.message).not.toContain("--- gateway");
  });

  it("says a gateway still running is the harness giving up, not a failure", () => {
    const error = gatewayBootFailure({
      budgetMs: 90_000,
      elapsedMs: 90_050,
      pid: undefined,
      status: { exitCode: null, signalCode: null },
    });
    expect(error.message).toContain("The harness stopped waiting for the gateway after 90000ms");
    expect(error.message).toContain("giving up on a slow boot, not a gateway that failed");
  });
});

describe("outputTail", () => {
  it("keeps only the newest output", () => {
    const tail = outputTail();
    tail.record("a".repeat(GATEWAY_OUTPUT_TAIL_CHARS));
    tail.record(Buffer.from("the end"));
    expect(tail.text()).toHaveLength(GATEWAY_OUTPUT_TAIL_CHARS);
    expect(tail.text().endsWith("the end")).toBe(true);
  });
});
