// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { GATEWAY_SHUTDOWN_BUDGET_MS } from "../../packages/core/src/gateway-lock.js";
import { GATEWAY_STOP_GRACE_SECONDS, stopContainer } from "../lib/docker-stop.mjs";

/** Simulate the Docker deadline without sleeping or starting a daemon. */
function dockerFixture({ drainSeconds = 45, exitCode = 0, stopError, inspectError } = {}) {
  const calls = [];
  let stoppedExit;
  const run = (command, args, options) => {
    expect(command).toBe("docker");
    calls.push({ args, options });
    if (args[0] === "stop") {
      stoppedExit = Number(args[2]) < drainSeconds ? 137 : exitCode;
      return { status: stopError ? 1 : 0, stdout: "fixture-container\n", stderr: stopError ?? "" };
    }
    if (args[0] === "inspect" && args[2] === "{{.State.ExitCode}}") {
      return {
        status: inspectError ? 1 : 0,
        stdout: `${stoppedExit}\n`,
        stderr: inspectError ?? "",
      };
    }
    if (args[0] === "inspect") {
      return {
        status: 0,
        stdout: JSON.stringify({ ExitCode: stoppedExit, OOMKilled: false }),
        stderr: "",
      };
    }
    if (args[0] === "logs") {
      return {
        status: 0,
        stdout: "gateway draining stores\n",
        stderr: "fixture shutdown detail\n",
      };
    }
    throw new Error(`Unexpected docker call: ${args.join(" ")}`);
  };
  return { calls, run };
}

describe("compiled Docker smoke shutdown", () => {
  it("allows a supported gateway drain that the old 20-second deadline killed", () => {
    const old = dockerFixture();
    expect(() => stopContainer("fixture-container", { run: old.run, graceSeconds: 20 })).toThrow(
      "exited with 137",
    );
    const current = dockerFixture();
    expect(() => stopContainer("fixture-container", { run: current.run })).not.toThrow();
    // There is no polling or sleep after a clean stop, and no diagnostic work on success.
    expect(current.calls.map(({ args }) => args[0])).toEqual(["stop", "inspect"]);
  });

  it("matches standalone Compose grace and exceeds the gateway's internal shutdown cap", () => {
    expect(GATEWAY_STOP_GRACE_SECONDS * 1000).toBeGreaterThan(GATEWAY_SHUTDOWN_BUDGET_MS);
    const installer = readFileSync(new URL("../install.sh", import.meta.url), "utf8");
    expect(installer).toContain(`stop_grace_period: ${GATEWAY_STOP_GRACE_SECONDS}s`);
  });

  it.each([1, 137])(
    "still rejects gateway exit %s and retains state plus both log streams",
    (exitCode) => {
      const fixture = dockerFixture({ exitCode });
      expect(() => stopContainer("fixture-container", { run: fixture.run })).toThrow(
        new RegExp(
          `exited with ${exitCode}.*OOMKilled.*gateway draining stores.*fixture shutdown detail`,
          "s",
        ),
      );
      expect(fixture.calls.map(({ args }) => args[0])).toEqual([
        "stop",
        "inspect",
        "inspect",
        "logs",
      ]);
    },
  );

  it.each([
    { stopError: "daemon stop request failed" },
    { inspectError: "daemon state request failed" },
  ])("retains failure diagnostics when Docker itself fails: %j", (failure) => {
    const fixture = dockerFixture(failure);
    expect(() => stopContainer("fixture-container", { run: fixture.run })).toThrow(
      new RegExp(`${Object.values(failure)[0]}.*OOMKilled.*gateway draining stores`, "s"),
    );
    expect(fixture.calls.at(-1).args).toEqual(["logs", "fixture-container"]);
    expect(fixture.calls.every(({ options }) => options.timeout > 0)).toBe(true);
  });
});
