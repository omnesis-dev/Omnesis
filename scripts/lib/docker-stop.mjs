// SPDX-License-Identifier: AGPL-3.0-or-later
// Copyright (c) 2026 Adrien Conrath

import { spawnSync } from "node:child_process";

// See #1502 — a smoke stop must allow the gateway its supported drain budget.
// Match the installer-generated standalone gateway's Compose grace. Docker
// returns as soon as the process exits; this is a ceiling, not a fixed wait.
export const GATEWAY_STOP_GRACE_SECONDS = 90;

function commandOutput(result) {
  return `${result.stdout ?? ""}${result.stderr ?? ""}${result.error ? `${result.error.message}\n` : ""}`;
}

/** Capture state (including OOMKilled) and logs before the caller removes its container. */
export function containerDiagnostics(name, run = spawnSync) {
  const options = { encoding: "utf8", timeout: 10_000 };
  const state = run("docker", ["inspect", "--format", "{{json .State}}", name], options);
  const logs = run("docker", ["logs", name], options);
  return `State:\n${commandOutput(state)}\nLogs:\n${commandOutput(logs)}`;
}

/** A smoke check must give the gateway its supported drain budget and still require a clean exit. */
export function stopContainer(
  name,
  { run = spawnSync, graceSeconds = GATEWAY_STOP_GRACE_SECONDS } = {},
) {
  const result = run("docker", ["stop", "--timeout", String(graceSeconds), name], {
    encoding: "utf8",
    timeout: (graceSeconds + 10) * 1000,
  });
  if (result.status !== 0) {
    throw new Error(
      `docker stop ${name} failed:\n${commandOutput(result)}${containerDiagnostics(name, run)}`,
    );
  }
  const inspected = run("docker", ["inspect", "--format", "{{.State.ExitCode}}", name], {
    encoding: "utf8",
    timeout: 10_000,
  });
  if (inspected.status !== 0) {
    throw new Error(
      `docker inspect ${name} failed:\n${commandOutput(inspected)}${containerDiagnostics(name, run)}`,
    );
  }
  const exit = inspected.stdout.trim();
  if (exit !== "0") {
    throw new Error(`${name} exited with ${exit}\n${containerDiagnostics(name, run)}`);
  }
}
